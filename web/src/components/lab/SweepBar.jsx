import { formatAge } from '../../format.js';
import { useNow } from '../../hooks.js';
import { progressState, progressText, sweepRef } from '../../lab/model.js';

const STATE_LABEL = { running: 'Running', stopped: 'Not running', complete: 'Complete', empty: 'No runs' };

const optionLabel = (sweep) => {
  const p = sweep.progress;
  const preset = sweep.preset && sweep.preset !== sweep.name ? ` (${sweep.preset})` : '';
  return `${sweep.name}${preset} · ${p.runsDone} of ${p.runs} runs · ${STATE_LABEL[progressState(p)].toLowerCase()}`;
};

export function SweepPicker({ sweeps, selected, onPick, missing }) {
  return (
    <label className="field field-inline lab-picker">
      <span>Sweep</span>
      <select value={selected ? String(sweepRef(selected)) : ''} onChange={(event) => onPick(event.target.value)} aria-invalid={missing ? 'true' : undefined}>
        {selected ? null : <option value="">{missing ? `No sweep called “${missing}”` : 'Choose a sweep'}</option>}
        {sweeps.map((sweep) => (
          <option key={sweep.id} value={String(sweepRef(sweep))}>
            {optionLabel(sweep)}
          </option>
        ))}
      </select>
    </label>
  );
}

// Its own component so that the clock that says how old the numbers are does not redraw the charts every second.
function Age({ at }) {
  const now = useNow(1000);
  return at ? <span>Last checked {formatAge(Math.max(0, now - at) / 1000)} ago</span> : null;
}

export function ProgressPanel({ progress, updatedAt, error }) {
  const state = progressState(progress);
  const share = progress && progress.generationsTotal ? progress.generationsDone / progress.generationsTotal : 0;
  return (
    <div className="lab-progress">
      <div className="lab-progress-line">
        <span className={state === 'running' ? 'live live-on' : `live lab-state-${state}`}>
          <span className="live-dot" aria-hidden="true" />
          {STATE_LABEL[state]}
        </span>
        <span className="lab-progress-text">{progressText(progress)}</span>
      </div>
      <div
        className="lab-bar"
        role="progressbar"
        aria-label="Generations finished"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(share * 100)}
      >
        <div className={`lab-bar-fill lab-bar-${state}`} style={{ width: `${share * 100}%` }} />
      </div>
      <p className="muted small lab-progress-age">
        <Age at={updatedAt} />
        {error ? ' · the last request failed, so this may be out of date' : ''}
      </p>
    </div>
  );
}
