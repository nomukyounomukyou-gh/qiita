import { useCallback, useEffect, useMemo, useState } from "react";
import type { FormEvent } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";

type Category = "staffing" | "inspection";
type Status = "open" | "working" | "closed";
type BoardCase = {
  id: string;
  category: Category;
  branch: string;
  subject: string;
  reason: string;
  details: Record<string, string | number>;
  severity: number;
  status: Status;
  assignee: string | null;
  note: string | null;
  revision: number;
  updatedAt: string;
  source: string;
};
type ImportSummary = { source: string; category: Category; rows: number; exceptions: number; importedAt: string };
type History = { id: number; priorStatus: Status; status: Status; assignee: string | null; note: string | null; changedAt: string };
type Board = { cases: BoardCase[]; imports: ImportSummary[]; hasMore: boolean };

const categoryLabel = { staffing: "欠員管理", inspection: "返却点検" };
const statusLabel = { open: "未対応", working: "対応中", closed: "完了" };
const dateTime = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit",
});

async function api<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch(path, options);
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body.error ?? "データを取得できませんでした。");
  }
  return response.json();
}

function StatusPill({ status }: { status: Status }) {
  return <span className={`status status-${status}`}><span />{statusLabel[status]}</span>;
}

function Detail({ item, refresh }: { item: BoardCase; refresh: () => Promise<void> }) {
  const [status, setStatus] = useState(item.status);
  const [assignee, setAssignee] = useState(item.assignee ?? "");
  const [note, setNote] = useState(item.note ?? "");
  const [history, setHistory] = useState<History[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(true);
  const [historyError, setHistoryError] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const dirty = status !== item.status || assignee !== (item.assignee ?? "") || note !== (item.note ?? "");

  useEffect(() => {
    let active = true;
    api<History[]>(`/api/cases/${item.id}/history`)
      .then((result) => { if (active) setHistory(result); })
      .catch(() => { if (active) setHistoryError(true); })
      .finally(() => { if (active) setLoadingHistory(false); });
    return () => { active = false; };
  }, [item.id]);

  async function save(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError("");
    try {
      await api<unknown>(`/api/cases/${item.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status, assignee, note, revision: item.revision }),
      });
      await refresh();
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <aside className="panel detail">
      <div className="detail-heading">
        <div><span className="category">{categoryLabel[item.category]}</span><h2>{item.branch}</h2><p>{item.subject}</p></div>
        <StatusPill status={item.status} />
      </div>
      <div className="reason">
        <h3>判定根拠 <strong>{item.reason}</strong></h3>
        <dl>{Object.entries(item.details).map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{value}</dd></div>)}</dl>
        <p className="source" title={item.source}>{item.source}</p>
      </div>
      <form onSubmit={save} className="edit">
        <h3>対応を記録</h3>
        <div className="form-row">
          <label>担当者<input value={assignee} onChange={(e) => setAssignee(e.target.value)} placeholder="担当者名" maxLength={80} required={status !== "open"} /></label>
          <label>対応状況<select aria-label="対応状況" value={status} onChange={(e) => setStatus(e.target.value as Status)}>
            {(Object.keys(statusLabel) as Status[]).map((key) => <option key={key} value={key}>{statusLabel[key]}</option>)}
          </select></label>
        </div>
        <label>対応メモ<textarea value={note} onChange={(e) => setNote(e.target.value)} placeholder="手配結果や次の対応" maxLength={500} rows={2} /></label>
        {error && <p className="form-error" role="alert">{error}</p>}
        <button className="primary" type="submit" disabled={!dirty || saving}>{saving ? "保存中…" : "保存"}</button>
      </form>
      <section className="history">
        <h3>対応履歴</h3>
        {loadingHistory ? <p>読込中…</p> : historyError ? <p>履歴を取得できませんでした。</p> : !history.length ? <p>対応履歴はまだありません。</p> :
          <ol>{history.map((change) => <li key={change.id}>
            <div><strong>{statusLabel[change.priorStatus]} → {statusLabel[change.status]}</strong><time>{dateTime.format(new Date(change.changedAt))}</time></div>
            <p>{[change.assignee, change.note].filter(Boolean).join(" ・ ")}</p>
          </li>)}</ol>}
      </section>
    </aside>
  );
}

function App() {
  const [board, setBoard] = useState<Board>();
  const [loadError, setLoadError] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const [category, setCategory] = useState("");
  const [branch, setBranch] = useState("");
  const [status, setStatus] = useState("");
  const [selected, setSelected] = useState<string>();

  const refresh = useCallback(async () => {
    try {
      setBoard(await api<Board>("/api/board"));
      setLoadError("");
    } catch (error) {
      setLoadError((error as Error).message);
    }
  }, []);
  useEffect(() => {
    void refresh();
    const timer = window.setInterval(refresh, 8000);
    return () => window.clearInterval(timer);
  }, [refresh]);

  const cases = board?.cases ?? [];
  const scoped = cases.filter((item) => (!category || item.category === category) && (!branch || item.branch === branch));
  const active = scoped.filter((item) => item.status !== "closed");
  const missing = active.filter((item) => item.category === "staffing").reduce((sum, item) => sum + item.severity, 0);
  const affected = new Set(active.map((item) => item.branch)).size;
  const filtered = scoped.filter((item) => !status || item.status === status);
  const current = filtered.find((item) => item.id === selected) ?? filtered[0];
  const branchNames = [...new Set(cases.map((item) => item.branch))].sort((a, b) => a.localeCompare(b, "ja"));
  const levels = useMemo(() => {
    const totals = new Map<string, number>();
    for (const item of board?.cases ?? []) {
      if (item.status === "closed" || (category && item.category !== category) || (branch && item.branch !== branch)) continue;
      totals.set(item.branch, (totals.get(item.branch) ?? 0) + 1);
    }
    return [...totals].sort((a, b) => b[1] - a[1]).slice(0, 5);
  }, [board, category, branch]);

  return (
    <>
      <header className="topbar">
        <div className="shell nav">
          <div className="brand"><span className="mark" aria-hidden="true"><i /><i /><i /></span>業務オペレーション</div>
          <button className="refresh" type="button" disabled={refreshing} onClick={async () => {
            setRefreshing(true);
            await refresh();
            setRefreshing(false);
          }}><span aria-hidden="true">↻</span>{refreshing ? "更新中…" : "最新に更新"}</button>
        </div>
      </header>

      <main className="shell">
        <div className="page-heading">
          <div><h1>例外対応ボード</h1><p>拠点から届く報告を確認し、対応が必要な案件を管理します。</p></div>
          {board?.imports[0] && <div className="latest"><span />最終取込 {dateTime.format(new Date(board.imports[0].importedAt))}</div>}
        </div>
        {loadError && <div className="notice" role="status">{loadError} 自動で再試行します。</div>}
        {board?.hasMore && <div className="notice" role="status">先頭500件を集計・表示しています。</div>}

        <div className="metrics" aria-label="対応状況の概要">
          <article className="metric metric-priority"><p>要対応</p><strong>{board ? active.length : "–"}</strong><span>件</span><small>未対応・対応中</small></article>
          <article className="metric"><p>不足人数</p><strong>{board ? missing : "–"}</strong><span>名</span><small>未完了の配員案件</small></article>
          <article className="metric"><p>影響拠点</p><strong>{board ? affected : "–"}</strong><span>拠点</span><small>現在対応が必要な拠点</small></article>
          <article className="metric branch-bars"><p>拠点別の要対応件数</p>
            {levels.length ? levels.slice(0, 3).map(([name, count]) => <div key={name}><span>{name}</span><meter min="0" max={levels[0][1]} value={count}>{count}</meter><strong>{count}</strong></div>) : <small>対応中の拠点データがありません。</small>}
          </article>
        </div>

        <div className="workspace">
          <section className="panel queue">
            <div className="queue-head"><h2>対応一覧</h2><span>{filtered.length}件</span></div>
            <div className="filters">
              <label>業務<select aria-label="業務" value={category} onChange={(e) => setCategory(e.target.value)}>
                <option value="">すべて</option><option value="staffing">欠員管理</option><option value="inspection">返却点検</option>
              </select></label>
              <label>拠点<select aria-label="拠点" value={branch} onChange={(e) => setBranch(e.target.value)}>
                <option value="">すべて</option>{branchNames.map((name) => <option key={name}>{name}</option>)}
              </select></label>
              <label>対応状況<select aria-label="対応状況" value={status} onChange={(e) => setStatus(e.target.value)}>
                <option value="">すべて</option>{(Object.keys(statusLabel) as Status[]).map((key) => <option key={key} value={key}>{statusLabel[key]}</option>)}
              </select></label>
            </div>
            {filtered.length ? <div className="cases">
              {filtered.map((item) => <button key={item.id} type="button" className={`case ${current?.id === item.id ? "selected" : ""}`}
                aria-pressed={current?.id === item.id} onClick={() => setSelected(item.id)}>
                <div className="case-main"><strong>{item.branch}</strong><small>{categoryLabel[item.category]} ・ {item.subject}</small></div>
                <span className="case-reason">{item.reason}</span>
                <StatusPill status={item.status} />
                <span className="chevron" aria-hidden="true">›</span>
              </button>)}
            </div> : <div className="empty">
              <h3>{board ? "表示する案件がありません" : "データを読み込んでいます"}</h3>
              <p>{board && (cases.length ? "絞り込み条件を変更してください。" : "CSVが取り込まれると、検出された例外がここに表示されます。")}</p>
            </div>}
            {board?.imports.length ? <section className="imports"><h3>最近の取込</h3>
              <ul>{board.imports.map((item) => <li key={item.source + item.importedAt}>
                <span title={item.source}>{item.source}</span><span>{item.rows}行 / 例外{item.exceptions}件</span>
              </li>)}</ul>
            </section> : null}
          </section>
          {current ? <Detail key={`${current.id}:${current.revision}`} item={current} refresh={async () => {
            setSelected(current.id);
            await refresh();
          }} /> :
            <aside className="panel detail empty"><h2>案件詳細</h2><p>対応一覧から案件を選ぶと、判定根拠と履歴が表示されます。</p></aside>}
        </div>
      </main>
    </>
  );
}

const container = document.getElementById("root");
if (container) createRoot(container).render(<App />);
