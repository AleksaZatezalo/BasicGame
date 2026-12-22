import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import CodeMirror, { ExternalChange } from '@uiw/react-codemirror';
import { python } from '@codemirror/lang-python';
import { oneDark } from '@codemirror/theme-one-dark';
import { api, loadExamples } from '../api.js';
import { arena } from '../arenaSocket.js';
import { useAuth } from '../auth.jsx';
import { useConfig } from '../config.jsx';
import { clearDraft, readDraft, writeDraft } from '../drafts.js';
import { EmptyState, ErrorBox, Spinner } from '../components/Feedback.jsx';
import PlayerStatus from '../components/PlayerStatus.jsx';
import RequireLogin from '../components/RequireLogin.jsx';
import { byteLength, formatDateTime, formatInt, formatMass, formatMs, formatSeconds } from '../format.js';
import { useArena, useAsync, useDocumentTitle, useRespawnCooldown } from '../hooks.js';

const TEMPLATE = 'NAME = "My Strategy"\n\n\ndef tick(view, mem, rng):\n    return {"move": 0.0}\n';

// Stable references: the editor reconfigures itself when these change identity.
const extensions = [python()];
const basicSetup = { tabSize: 4, foldGutter: false };

export default function PlayPage() {
  useDocumentTitle('Play');
  return (
    <div className="page page-wide">
      <RequireLogin message="Log in to write a strategy and spawn your blob.">
        <Editor />
      </RequireLogin>
    </div>
  );
}

function saveNotice(err) {
  if (err.status === 422) {
    return {
      kind: 'error',
      text: err.message || 'The strategy was rejected.',
      errors: Array.isArray(err.body.errors) ? err.body.errors : [],
    };
  }
  if (err.status === 429) {
    const wait = err.body.retryMs ? ` Try again in ${formatSeconds(err.body.retryMs)}.` : '';
    return { kind: 'error', text: `You are uploading too fast.${wait}` };
  }
  return { kind: 'error', text: err.message };
}

function spawnNotice(err) {
  switch (err.status) {
    case 404:
      return 'That strategy no longer exists. Pick or save another one.';
    case 409:
      return 'You already have a blob alive or queued. A strategy cannot be swapped while its blob is alive.';
    case 429:
      return `Respawn cooldown: you can spawn again in ${formatSeconds(err.body.retryMs || 0)}.`;
    case 503:
      return 'The strategy sandbox is not ready yet. Try again in a few seconds.';
    default:
      return err.message;
  }
}

function Editor() {
  const { config } = useConfig();
  const limits = config.strategy;
  const { account } = useAuth();
  const { playerState } = useArena();
  const [params, setParams] = useSearchParams();

  // Pick up where the editor was left (see drafts.js).
  const [draft] = useState(() => readDraft(account.id));
  const [source, setSource] = useState(draft ? draft.source : TEMPLATE);
  // The text the editor was last loaded or saved with, and the saved strategy it belongs to (id),
  // if any. A template or example has no id until it is saved.
  const [base, setBase] = useState(draft ? draft.base : { id: null, source: TEMPLATE });
  const [validation, setValidation] = useState(null); // { result, source }
  const [busy, setBusy] = useState(null); // 'load' | 'validate' | 'save' | 'spawn'
  const [notice, setNotice] = useState(null); // { kind, text, errors?, action? }
  const [retryEndsAt, setRetryEndsAt] = useState(0);
  const viewRef = useRef(null);

  const strategiesQuery = useAsync(() => api.strategies(), []);
  const examplesQuery = useAsync(loadExamples, []);
  const strategies = strategiesQuery.data?.strategies || [];
  const examples = examplesQuery.data || [];
  const cooldown = useRespawnCooldown(retryEndsAt);

  const bytes = useMemo(() => byteLength(source), [source]);
  const overLimit = bytes > limits.maxSourceBytes;
  const unsaved = source !== base.source;
  const needsSave = base.id === null || unsaved;
  const status = playerState?.status;

  const confirmDiscard = () => !unsaved || window.confirm('Discard the unsaved changes in the editor?');
  const unsavedRef = useRef(unsaved);
  unsavedRef.current = unsaved;

  useEffect(() => {
    if (base.id === null && base.source === TEMPLATE && source === TEMPLATE) clearDraft(account.id);
    else writeDraft(account.id, { source, base });
  }, [account.id, source, base]);

  const jumpToLine = useCallback((line) => {
    const view = viewRef.current;
    if (!view) return;
    const n = Math.min(Math.max(1, Number(line) || 1), view.state.doc.lines);
    view.dispatch({ selection: { anchor: view.state.doc.line(n).from }, scrollIntoView: true });
    view.focus();
  }, []);

  // Replace the editor's text (loading a strategy or example). The component would apply a new
  // `value` itself, but waits until typing has paused; applying it here makes it instant.
  const loadIntoEditor = useCallback((text) => {
    setSource(text);
    const view = viewRef.current;
    if (view && view.state.doc.toString() !== text) {
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: text },
        annotations: ExternalChange.of(true),
      });
    }
  }, []);

  const applyExample = useCallback(
    (example) => {
      loadIntoEditor(example.source);
      setBase({ id: null, source: example.source });
      setValidation(null);
      setNotice({
        kind: 'info',
        text: `Loaded the example “${example.title}”. Edit it, then Validate and save it as your own.`,
      });
    },
    [loadIntoEditor],
  );

  // /play?example=<slug> preloads an example once the list is here (after asking, if that would
  // throw away unsaved edits). The ref keeps StrictMode's second effect run from asking twice.
  const exampleSlug = params.get('example');
  const handledSlug = useRef(null);
  useEffect(() => {
    if (!exampleSlug) {
      handledSlug.current = null;
      return;
    }
    if (!examplesQuery.data || handledSlug.current === exampleSlug) return;
    handledSlug.current = exampleSlug;
    const example = examplesQuery.data.find((e) => e.slug === exampleSlug);
    if (!example) setNotice({ kind: 'error', text: `There is no example called “${exampleSlug}”.` });
    else if (!unsavedRef.current || window.confirm('Discard the unsaved changes in the editor?')) applyExample(example);
    setParams({}, { replace: true });
  }, [exampleSlug, examplesQuery.data, applyExample, setParams]);

  async function openStrategy(item) {
    if (busy || !confirmDiscard()) return;
    setBusy('load');
    setNotice(null);
    try {
      const { strategy } = await api.strategy(item.id);
      loadIntoEditor(strategy.source);
      setBase({ id: strategy.id, source: strategy.source });
      setValidation(null);
    } catch (err) {
      setNotice({ kind: 'error', text: err.message });
    } finally {
      setBusy(null);
    }
  }

  function startNew() {
    if (busy || !confirmDiscard()) return;
    loadIntoEditor(TEMPLATE);
    setBase({ id: null, source: TEMPLATE });
    setValidation(null);
    setNotice(null);
  }

  function chooseExample(event) {
    const example = examples.find((e) => e.slug === event.target.value);
    if (example && confirmDiscard()) applyExample(example);
  }

  async function validate() {
    setBusy('validate');
    setNotice(null);
    try {
      const result = await api.validate(source);
      setValidation({ result, source });
    } catch (err) {
      setNotice({ kind: 'error', text: err.message });
    } finally {
      setBusy(null);
    }
  }

  // Resolves to the saved strategy, or null after showing why it failed.
  async function saveCurrent() {
    setBusy('save');
    setNotice(null);
    try {
      const { strategy } = await api.saveStrategy(source);
      setBase({ id: strategy.id, source });
      strategiesQuery.reload();
      setNotice({ kind: 'success', text: `Saved as ${strategy.name} v${strategy.version}.` });
      return strategy;
    } catch (err) {
      setNotice(saveNotice(err));
      return null;
    } finally {
      setBusy(null);
    }
  }

  async function spawn() {
    setNotice(null);
    let strategyId = base.id;
    if (needsSave) {
      const saved = await saveCurrent();
      if (!saved) return;
      strategyId = saved.id;
    }
    setBusy('spawn');
    try {
      const res = await api.spawn(strategyId);
      if (res && res.state) arena.setPlayerState(res.state);
      const queued = res?.state?.status === 'queued';
      setNotice({
        kind: 'success',
        text: queued
          ? 'The arena is full, so you are queued. Your blob spawns as soon as there is room.'
          : 'Spawned! Your blob is in the arena.',
        action: { to: '/', label: 'Watch the arena' },
      });
    } catch (err) {
      if (err.status === 429) setRetryEndsAt(Date.now() + (err.body.retryMs || 0));
      if (err.status === 409) {
        api.me().then((res) => res.state && arena.setPlayerState(res.state), () => {});
      }
      setNotice({ kind: 'error', text: spawnNotice(err) });
    } finally {
      setBusy(null);
    }
  }

  let spawnBlock = null;
  if (status === 'alive') spawnBlock = 'Your blob is alive. A strategy cannot be swapped mid-life: save your changes, terminate this blob, and spawn the new version.';
  else if (status === 'queued') spawnBlock = 'You are queued; your blob spawns as soon as there is room.';
  else if (cooldown > 0) spawnBlock = `Respawn cooldown: you can spawn again in ${formatSeconds(cooldown)}.`;

  const working = busy !== null;
  const aliveStrategy = playerState?.strategyId != null ? strategies.find((s) => s.id === playerState.strategyId) : null;
  const current = base.id !== null ? strategies.find((s) => s.id === base.id) : null;
  const nothingToSave = base.id !== null && !unsaved;

  return (
    <div className="play">
      <aside className="play-side">
        <section className="card">
          <h2>Your blob</h2>
          <PlayerStatus
            variant="plain"
            extraCooldownEndsAt={retryEndsAt}
            strategyLabel={aliveStrategy ? `${aliveStrategy.name} v${aliveStrategy.version}` : null}
          />
          {status === 'alive' ? (
            <Link className="btn btn-small" to="/">
              Watch the arena
            </Link>
          ) : null}
        </section>

        <section className="card">
          <div className="side-head">
            <h2>My strategies</h2>
            <button type="button" className="btn btn-small" onClick={startNew} disabled={working}>
              New
            </button>
          </div>
          {strategiesQuery.error ? <ErrorBox error={strategiesQuery.error} onRetry={strategiesQuery.reload} /> : null}
          {strategiesQuery.loading && !strategiesQuery.data ? <Spinner label="Loading…" /> : null}
          {strategiesQuery.data && !strategies.length ? (
            <EmptyState>Nothing saved yet. Write one, then Save as new version.</EmptyState>
          ) : null}
          <ul className="strategy-list">
            {strategies.map((s) => (
              <li key={s.id}>
                <button
                  type="button"
                  className={s.id === base.id ? 'strategy-item active' : 'strategy-item'}
                  onClick={() => openStrategy(s)}
                  aria-current={s.id === base.id ? 'true' : undefined}
                  disabled={working}
                >
                  <span className="strategy-title">
                    <span className="strategy-name">{s.name}</span> <span className="muted">v{s.version}</span>
                  </span>
                  <span className="strategy-meta">
                    {formatDateTime(s.createdAt)} · best peak {s.bestPeakMass ? formatMass(s.bestPeakMass) : '–'}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          <Link className="side-link" to="/lives">
            My past lives and post-mortems →
          </Link>
        </section>

        <section className="card">
          <label className="field">
            <span>Start from an example</span>
            <select value="" onChange={chooseExample} disabled={!examples.length || working}>
              <option value="">{examplesQuery.loading ? 'Loading examples…' : 'Choose an example…'}</option>
              {examples.map((example) => (
                <option key={example.slug} value={example.slug}>
                  {example.title}
                </option>
              ))}
            </select>
          </label>
          {examplesQuery.error ? <p className="muted small">Examples could not be loaded.</p> : null}
          <Link className="side-link" to="/docs/strategy-api">
            Strategy API reference →
          </Link>
        </section>
      </aside>

      <section className="play-main">
        <div className="toolbar">
          <div className="toolbar-title">
            {base.id !== null ? (
              <span>
                {current ? `${current.name} v${current.version}` : `Saved strategy #${base.id}`}
                {unsaved ? <span className="tag tag-warn">unsaved changes</span> : <span className="tag">saved</span>}
              </span>
            ) : (
              <span>
                New strategy <span className={unsaved ? 'tag tag-warn' : 'tag'}>not saved yet</span>
              </span>
            )}
          </div>
          <div className="toolbar-actions">
            <button type="button" className="btn" onClick={validate} disabled={working}>
              {busy === 'validate' ? 'Validating…' : 'Validate'}
            </button>
            <button
              type="button"
              className="btn"
              onClick={saveCurrent}
              disabled={working || overLimit || nothingToSave}
              title={nothingToSave ? 'The editor matches the saved version: nothing new to save' : 'Upload this source as a new immutable version'}
            >
              {busy === 'save' ? 'Saving…' : 'Save as new version'}
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={spawn}
              disabled={working || overLimit || spawnBlock !== null}
              title={spawnBlock || (needsSave ? 'Saves your changes as a new version, then spawns it' : 'Put this strategy in the arena')}
            >
              {busy === 'spawn' ? 'Spawning…' : cooldown > 0 && status !== 'alive' && status !== 'queued' ? `Spawn (${formatSeconds(cooldown)})` : 'Spawn'}
            </button>
          </div>
        </div>

        {spawnBlock ? <p className="hint">{spawnBlock}</p> : null}

        <div className="editor-frame" role="group" aria-label="Strategy source code">
          <CodeMirror
            value={source}
            onChange={setSource}
            onCreateEditor={(view) => {
              viewRef.current = view;
            }}
            theme={oneDark}
            extensions={extensions}
            basicSetup={basicSetup}
            minHeight="340px"
            maxHeight="62vh"
          />
        </div>
        <div className="editor-foot">
          <span className={overLimit ? 'bytes bytes-over' : 'bytes'}>
            {formatInt(bytes)} / {formatInt(limits.maxSourceBytes)} bytes
            {overLimit ? ' — too large to save' : ''}
          </span>
          <span className="muted small">
            NAME up to {limits.maxNameLength} characters · {limits.maxCallMs} ms per call · mem {formatInt(limits.maxMemBytes)} bytes ·
            last {limits.maxPrintLines} print() lines
          </span>
        </div>

        {notice ? <Notice notice={notice} onJump={jumpToLine} /> : null}
        {validation ? (
          <ValidationReport validation={validation} currentSource={source} onJump={jumpToLine} />
        ) : null}
      </section>
    </div>
  );
}

function Notice({ notice, onJump }) {
  return (
    <div className={`alert alert-${notice.kind}`} role={notice.kind === 'error' ? 'alert' : 'status'}>
      <div className="alert-body">
        <span>{notice.text}</span>
        {notice.errors && notice.errors.length ? <ErrorList errors={notice.errors} onJump={onJump} /> : null}
      </div>
      {notice.action ? (
        <Link className="btn btn-small" to={notice.action.to}>
          {notice.action.label}
        </Link>
      ) : null}
    </div>
  );
}

function ErrorList({ errors, onJump }) {
  return (
    <ul className="error-list">
      {errors.map((e, i) => (
        <li key={i}>
          <button type="button" className="linklike" onClick={() => onJump(e.line)} title="Jump to this line">
            line {e.line}
            {e.col != null ? `:${e.col}` : ''}
          </button>
          <span>{e.message}</span>
        </li>
      ))}
    </ul>
  );
}

function ValidationReport({ validation, currentSource, onJump }) {
  const { result, source } = validation;
  const stale = source !== currentSource;
  const errors = Array.isArray(result.errors) ? result.errors : [];

  return (
    <section className={result.ok ? 'report report-ok' : 'report report-bad'} aria-label="Validation result">
      <div className="report-head">
        <strong>{result.ok ? 'Valid: passed validation and the dry run' : 'Not valid yet'}</strong>
        {result.name ? (
          <span>
            NAME: <code>{result.name}</code>
          </span>
        ) : null}
        {stale ? <span className="tag tag-warn">edited since this check</span> : null}
      </div>
      {errors.length ? <ErrorList errors={errors} onJump={onJump} /> : null}
      {result.run ? (
        <RunReport run={result.run} />
      ) : (
        <p className="muted small">The dry run is skipped until validation passes.</p>
      )}
    </section>
  );
}

function RunReport({ run }) {
  const prints = Array.isArray(run.prints) ? run.prints : [];
  return (
    <div className="run">
      <div className="run-head">
        <span className={run.ok ? 'tag tag-ok' : 'tag tag-bad'}>{run.ok ? 'dry run ok' : 'dry run failed'}</span>
        <span className="muted">tick() took {formatMs(run.ms)}</span>
      </div>
      {run.error ? <pre className="md-pre pre-error">{run.error}</pre> : null}
      <div className="run-cols">
        <div>
          <h4>Returned action</h4>
          <pre className="md-pre">{run.action == null ? 'None (the last move stays in effect)' : JSON.stringify(run.action, null, 2)}</pre>
        </div>
        <div>
          <h4>print() output</h4>
          {prints.length ? <pre className="md-pre">{prints.join('\n')}</pre> : <p className="muted small">Nothing printed.</p>}
        </div>
      </div>
    </div>
  );
}
