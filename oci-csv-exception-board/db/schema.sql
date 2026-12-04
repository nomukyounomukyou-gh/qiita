CREATE TABLE board_imports (
  import_key VARCHAR2(64 CHAR) PRIMARY KEY,
  object_name VARCHAR2(1024 BYTE) NOT NULL,
  object_etag VARCHAR2(128 BYTE) NOT NULL,
  event_id VARCHAR2(128 BYTE),
  category VARCHAR2(16 CHAR) NOT NULL,
  row_count NUMBER(8) NOT NULL,
  exception_count NUMBER(8) NOT NULL,
  imported_at TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL,
  CONSTRAINT board_import_category CHECK (category IN ('staffing', 'inspection'))
);

CREATE TABLE board_cases (
  case_id VARCHAR2(36 CHAR) PRIMARY KEY,
  import_key VARCHAR2(64 CHAR) NOT NULL REFERENCES board_imports(import_key),
  branch VARCHAR2(120 CHAR) NOT NULL,
  subject VARCHAR2(160 CHAR) NOT NULL,
  reason VARCHAR2(500 CHAR) NOT NULL,
  details_json VARCHAR2(2000 CHAR) NOT NULL CHECK (details_json IS JSON),
  severity NUMBER(8) NOT NULL,
  status VARCHAR2(16 CHAR) DEFAULT 'open' NOT NULL,
  assignee VARCHAR2(80 CHAR),
  response_note VARCHAR2(500 CHAR),
  revision NUMBER(8) DEFAULT 1 NOT NULL,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL,
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL,
  CONSTRAINT board_case_status CHECK (status IN ('open', 'working', 'closed'))
);

CREATE INDEX board_cases_import_ix ON board_cases(import_key);
CREATE INDEX board_cases_status_ix ON board_cases(status, severity);

CREATE TABLE board_case_history (
  history_id NUMBER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  case_id VARCHAR2(36 CHAR) NOT NULL REFERENCES board_cases(case_id),
  prior_status VARCHAR2(16 CHAR) NOT NULL,
  status VARCHAR2(16 CHAR) NOT NULL,
  assignee VARCHAR2(80 CHAR),
  response_note VARCHAR2(500 CHAR),
  changed_at TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL
);

CREATE INDEX board_history_case_ix ON board_case_history(case_id, history_id);
