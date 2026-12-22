import { useEffect, useId, useRef, useState } from 'react';
import { api } from '../../api.js';
import { formatAge } from '../../format.js';
import { useNow } from '../../hooks.js';
import { CUSTOM, blanks, canResume, check, costText, describeLast, describeRunner, emptyForm, isActive, nameOf, presetLabel, resumeRequest } from '../../lab/runner.js';
import { ErrorBox, Spinner } from '../Feedback.jsx';

const DOT = { running: 'live live-on', stopping: 'live lab-state-stopped', external: 'live lab-state-stopped', idle: 'live lab-state-empty' };

function Field({ label, hint, problem, children }) {
  const id = useId();
  return (
    <div className="lab-run-field">
      <label htmlFor={id}>{label}</label>
      {children({ id, 'aria-invalid': problem ? 'true' : undefined, 'aria-describedby': `${id}-note` })}
      <small id={`${id}-note`} className={problem ? 'lab-run-problem' : 'muted'}>
        {problem ?? hint}
      </small>
    </div>
  );
}

// What the runner has said, newest at the bottom; it stays at the bottom while the reader is there.
function Log({ lines }) {
  const ref = useRef(null);
  const atEnd = useRef(true);
  useEffect(() => {
    const el = ref.current;
    if (el && atEnd.current) el.scrollTop = el.scrollHeight;
  }, [lines]);
  if (lines.length === 0) return null;
  return (
    <details className="lab-run-log">
      <summary>
        What the runner has said ({lines.length} {lines.length === 1 ? 'line' : 'lines'})
      </summary>
      <pre
        ref={ref}
        tabIndex={0}
        aria-label="What the runner has said"
        onScroll={(event) => {
          const el = event.currentTarget;
          atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
        }}
      >
        {lines.join('\n')}
      </pre>
    </details>
  );
}

function Form({ form, options, sweeps, selected, runner, update, onStart, onResume }) {
  const { problems, cost } = check(form, options, sweeps);
  const problemOf = (field) => problems.find((p) => p.field === field)?.message;
  const custom = form.preset === CUSTOM;
  const blank = blanks(form, options);
  const counted = blank.preset ? "Blank: the preset's" : 'Needed when there is no preset';
  const listed = blank.preset ? "Blank: the preset's" : "Blank: the grid's";
  const more = (
    <div className="lab-run-grid">
      <Field label="Seeds" hint={counted} problem={problemOf('seeds')}>
        {(a) => <input {...a} type="text" inputMode="numeric" value={form.seeds} placeholder={blank.seeds} onChange={(e) => update({ seeds: e.target.value })} autoComplete="off" />}
      </Field>
      <Field label="Generations" hint={counted} problem={problemOf('generations')}>
        {(a) => <input {...a} type="text" inputMode="numeric" value={form.generations} placeholder={blank.generations} onChange={(e) => update({ generations: e.target.value })} autoComplete="off" />}
      </Field>
      <Field label="Killer gains" hint={`Numbers from 0 to 1, separated by commas. ${listed}`} problem={problemOf('killerGain')}>
        {(a) => <input {...a} type="text" value={form.killerGain} placeholder={blank.killerGain} onChange={(e) => update({ killerGain: e.target.value })} autoComplete="off" spellCheck={false} />}
      </Field>
      <Field label="Mean partnership seconds" hint={`Seconds above 0, or never, separated by commas. ${listed}`} problem={problemOf('meanPartnership')}>
        {(a) => <input {...a} type="text" value={form.meanPartnership} placeholder={blank.meanPartnership} onChange={(e) => update({ meanPartnership: e.target.value })} autoComplete="off" spellCheck={false} />}
      </Field>
    </div>
  );
  return (
    <form
      className="lab-run-form"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (problems.length === 0) onStart(check(form, options, sweeps).request);
      }}
    >
      <p className="muted small">
        A sweep runs on this machine, one at a time, in a process of its own that gives way to the arena. It stops if the server does; every run keeps what it has stored, and the sweep can be taken up again.
      </p>
      <div className="lab-run-grid">
        <Field label="Preset" hint="The settings it runs over" problem={problemOf('preset')}>
          {(a) => (
            <select {...a} value={form.preset} onChange={(e) => update({ preset: e.target.value })}>
              {options.presets.map((p) => (
                <option key={p.name} value={p.name}>
                  {presetLabel(p)}
                </option>
              ))}
              <option value={CUSTOM}>Axes of my own</option>
            </select>
          )}
        </Field>
        <Field label="Name" hint="Letters, digits, dots, hyphens and underscores" problem={problemOf('name')}>
          {(a) => <input {...a} type="text" value={nameOf(form, sweeps)} onChange={(e) => update({ name: e.target.value })} autoComplete="off" spellCheck={false} />}
        </Field>
        <Field label="Processes" hint={`This machine has ${options.cores}; ${options.defaultProcs} if blank`} problem={problemOf('procs')}>
          {(a) => <input {...a} type="text" inputMode="numeric" value={form.procs} placeholder={String(options.defaultProcs)} onChange={(e) => update({ procs: e.target.value })} autoComplete="off" />}
        </Field>
      </div>
      {custom ? (
        more
      ) : (
        <details className="lab-run-more">
          <summary>More settings</summary>
          {more}
        </details>
      )}
      <p className="lab-run-cost" aria-live="polite">
        {costText(cost)}
      </p>
      <div className="row lab-run-actions">
        <button type="submit" className="btn btn-primary" disabled={runner.busy || problems.length > 0}>
          {runner.busy ? 'Working…' : 'Start sweep'}
        </button>
        {canResume(selected, runner.data) ? (
          <button type="button" className="btn" disabled={runner.busy} onClick={onResume}>
            Take up “{selected.name}” again
          </button>
        ) : null}
      </div>
    </form>
  );
}

/**
 * Starting, watching and stopping a sweep, for the arena's admin. `runner` is what useRunner returns, `sweeps` the sweeps in
 * the results (so that a name is suggested that none has), `selected` the one on show (the one it can take up again), and
 * `onStarted(name)` is told when a new sweep has begun.
 */
export default function RunPanel({ runner, sweeps, selected, onStarted, expandedByDefault }) {
  const headingId = useId();
  const { data, error, busy, actionError, run } = runner;
  const [typed, setTyped] = useState(null);
  const [open, setOpen] = useState(null);
  const options = data?.options;
  const form = typed ?? (options ? emptyForm(options) : null);
  const view = data ? describeRunner(data) : null;
  const last = data && !isActive(data) ? describeLast(data.last) : null;
  const now = useNow(1000, data?.state === 'running');
  const formShown = Boolean(data) && !isActive(data) && data.state !== 'external';
  const hasMore = formShown || isActive(data) || Boolean(data?.last) || (data?.log.length ?? 0) > 0;
  // Open when there is something to see or do: a sweep under way, or how the last one ended, or no results to look at instead.
  const expanded = open ?? (expandedByDefault || isActive(data) || Boolean(data?.last));

  const start = async (request) => {
    const answer = await run(() => api.lab.start(request));
    if (!answer) return;
    setTyped((f) => (f ? { ...f, name: null } : f)); // the next one is suggested a name of its own
    if (onStarted) onStarted(request.name);
  };

  return (
    <section className="card lab-run" aria-labelledby={headingId}>
      <div className="lab-run-head">
        <h2 id={headingId}>Run an experiment</h2>
        {view ? (
          <div className="lab-run-state">
            <span className={DOT[view.tone]} role="status">
              <span className="live-dot" aria-hidden="true" />
              <span className="lab-run-text">{view.text}</span>
            </span>
            {data.state === 'running' && data.sweep?.startedAt ? <span className="muted small">Started {formatAge((now - Date.parse(data.sweep.startedAt)) / 1000)} ago</span> : null}
          </div>
        ) : null}
        <div className="row lab-run-buttons">
          {data && isActive(data) ? (
            <button type="button" className="btn btn-small" disabled={busy || data.state === 'stopping'} onClick={() => run(() => api.lab.stop())}>
              {data.state === 'stopping' ? 'Stopping…' : 'Stop'}
            </button>
          ) : null}
          {hasMore ? (
            <button type="button" className="btn btn-small" aria-expanded={expanded} onClick={() => setOpen(!expanded)}>
              {formShown ? (expanded ? 'Hide' : 'New sweep') : expanded ? 'Hide output' : 'Show output'}
            </button>
          ) : null}
        </div>
      </div>

      {!data && !error ? <Spinner label="Asking the runner…" /> : null}
      {error ? <ErrorBox error={error}>{data ? 'What is shown may be out of date.' : null}</ErrorBox> : null}

      {data && expanded ? (
        <>
          {actionError ? <ErrorBox error={actionError} /> : null}
          {formShown ? (
            <Form
              form={form}
              options={options}
              sweeps={sweeps}
              selected={selected}
              runner={runner}
              update={(patch) => setTyped({ ...form, ...patch })}
              onStart={start}
              onResume={() => run(() => api.lab.start(resumeRequest(selected.name, form, options)))}
            />
          ) : null}
          {last ? (
            <div className={`lab-run-last lab-run-last-${last.tone}`}>
              <p>{last.text}</p>
              {last.failures.length > 0 ? (
                <ul className="small">
                  {last.failures.map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}
          <Log lines={data.log} />
        </>
      ) : null}
      {data && !expanded && actionError ? <ErrorBox error={actionError} /> : null}
    </section>
  );
}
