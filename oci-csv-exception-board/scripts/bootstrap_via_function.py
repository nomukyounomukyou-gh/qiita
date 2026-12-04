"""Initialize the new private ADB with an encrypted, synchronous one-time request."""
import argparse
import base64
from io import BytesIO
import json
from pathlib import Path
import secrets
import subprocess
import time
from zipfile import ZIP_DEFLATED, ZipFile

import oci
from cryptography.hazmat.primitives.ciphers.aead import AESGCM


ROOT = Path(__file__).resolve().parents[1]
ENTRY = r'''
const { createDecipheriv } = require("node:crypto");
const { bootstrap } = require("./backend/src/bootstrap");
process.chdir(__dirname);
require("@fnproject/fdk").handle(async (request) => {
  const env = process.env;
  try {
    const key = Buffer.from(env.BOOTSTRAP_KEY, "hex");
    const cipher = Buffer.from(request.sealed, "base64");
    const decoder = createDecipheriv("aes-256-gcm", key, Buffer.from(request.iv, "base64"));
    decoder.setAuthTag(cipher.subarray(-16));
    const password = JSON.parse(Buffer.concat([decoder.update(cipher.subarray(0, -16)), decoder.final()]));
    key.fill(0);
    env.DB_USER = "BOARD_APP";
    env.DB_WORKER_USER = "BOARD_WORKER";
    env.DB_PASSWORD = password.app;
    env.DB_WORKER_PASSWORD = password.worker;
    env.DB_ADMIN_PASSWORD = password.admin;
    await bootstrap();
    return { status: "initialized" };
  } catch (error) {
    return { status: "failed", code: error.code ?? error.name };
  } finally {
    delete env.DB_ADMIN_PASSWORD;
    delete env.DB_PASSWORD;
    delete env.DB_WORKER_PASSWORD;
  }
});
'''


def archive():
    output = BytesIO()
    with ZipFile(ROOT / "functions/dist/function.zip") as original, ZipFile(output, "w", ZIP_DEFLATED) as zip_file:
        for entry in original.namelist():
            if entry.startswith(("node_modules/", "function/db/")):
                zip_file.writestr(entry, original.read(entry))
        zip_file.writestr("function/index.js", ENTRY)
        zip_file.write(ROOT / "dist/backend/src/bootstrap.js", "function/backend/src/bootstrap.js")
        zip_file.write(ROOT / "db/schema.sql", "function/db/schema.sql")
    return base64.b64encode(output.getvalue()).decode()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--config", required=True)
    parser.add_argument("--terraform", default="terraform")
    args = parser.parse_args()
    results = json.loads(subprocess.check_output(
        [args.terraform, "-chdir=terraform", "output", "-json"], cwd=ROOT, text=True, encoding="utf-8",
    ))
    outputs = {name: item["value"] for name, item in results.items()}
    settings = json.loads((ROOT / ".local/base.tfvars.json").read_text("utf-8-sig"))
    config = dict(oci.config.from_file(args.config), region=outputs["region"])
    database = oci.database.DatabaseClient(config).get_autonomous_database(outputs["adb_id"]).data
    if (database.db_name.lower() != settings["name"] or database.compartment_id != settings["compartment_id"]
            or not database.private_endpoint_ip):
        raise RuntimeError("The target must be this Terraform stack's new private ADB.")
    profiles = {entry.value for entry in database.connection_strings.profiles
                if entry.tls_authentication == "SERVER" and entry.consumer_group.upper() == "LOW"
                and entry.host_format == "FQDN"}
    if len(profiles) != 1:
        raise RuntimeError("Did not find the expected private TLS connection profile.")
    management = oci.functions.FunctionsManagementClient(config, timeout=(10, 60))
    existing = management.get_function(outputs["function_id"]).data
    application = management.get_application(existing.application_id).data
    if application.compartment_id != settings["compartment_id"] or application.display_name != settings["name"] + "-intake":
        raise RuntimeError("The initialization must run in the new stack's private Functions application.")

    models = oci.functions.models
    key = AESGCM.generate_key(bit_length=256)
    iv = secrets.token_bytes(12)
    payload = json.dumps({role: settings[f"db_{role}_password"] for role in ("admin", "app", "worker")}).encode()
    encrypted = AESGCM(key).encrypt(iv, payload, None)
    encoded_body = json.dumps({
        "iv": base64.b64encode(iv).decode(), "sealed": base64.b64encode(encrypted).decode(),
    }).encode()
    name = "init-once-" + secrets.token_hex(6)
    created = None
    try:
        created = management.create_function(models.CreateFunctionDetails(
            application_id=application.id, display_name=name, memory_in_mbs=512, timeout_in_seconds=120,
            config={"BOOTSTRAP_KEY": key.hex(), "DB_CONNECT_STRING": profiles.pop()},
            source_details=models.CreateArchiveFunctionSourceDetails(
                archive_source_details=models.CreateDirectArchiveSourceDetails(archive_file=archive()),
                handler="index.js",
                runtime_config=models.CreateFunctionUpdateRuntimeConfig(functions_runtime_name="node24.ol9"),
            ),
        )).data
        active = oci.wait_until(management, management.get_function(created.id), "lifecycle_state", "ACTIVE",
                                max_wait_seconds=180, max_interval_seconds=5).data
        invoke = oci.functions.FunctionsInvokeClient(config, service_endpoint=active.invoke_endpoint,
                                                    timeout=(10, 135), retry_strategy=oci.retry.NoneRetryStrategy())
        for attempt in range(8):
            try:
                response = invoke.invoke_function(active.id, invoke_function_body=encoded_body)
                break
            except oci.exceptions.ServiceError as error:
                if error.status != 404 or attempt == 7:
                    raise
                if attempt == 0:
                    print("Waiting for the one-time function invocation endpoint to propagate.", flush=True)
                time.sleep(10)
        result = json.loads(response.data.content)
        if result["status"] != "initialized":
            raise RuntimeError("ADB initialization returned " + result.get("code", "unknown error"))
        print("New private ADB schema initialized.")
    finally:
        if created:
            management.delete_function(created.id)
            deadline = time.monotonic() + 150
            while time.monotonic() < deadline:
                try:
                    if management.get_function(created.id).data.lifecycle_state == "DELETED":
                        break
                except oci.exceptions.ServiceError as error:
                    if error.status == 404:
                        break
                    raise
                time.sleep(5)
            else:
                raise RuntimeError("Could not confirm deletion of the one-time initialization helper.")
            print("One-time initialization helper deleted.")


if __name__ == "__main__":
    main()
