import { formatDateTime } from '../../format.js';

// How a sweep was made, so that its numbers can be reproduced: the code it ran on, the configuration it ran with, and the settings.
export default function RunDetails({ sweep }) {
  const rows = [
    ['Name', sweep.name],
    ['Preset', sweep.preset ?? 'none'],
    ['Started', formatDateTime(Date.parse(sweep.createdAt))],
    ['Code', sweep.gitCommit ? `${sweep.gitCommit.slice(0, 12)}${sweep.gitDirty ? ' with uncommitted changes' : ''}` : 'not recorded'],
    ['Configuration hash', sweep.configHash],
    ['Seeds for each cell', sweep.seeds],
    ['Generations for each seed', sweep.generations],
    ['Players in a generation', sweep.population],
    ['Strategies', sweep.strategies.join(', ')],
    ['Killing', sweep.settings?.killing === false ? 'off: no strategy eats anyone' : 'on'],
    ['Starting shares', sweep.settings ? sweep.settings.startingShares.map((s) => `${s.name} ${Number((100 * s.share).toFixed(1))}%`).join(', ') : 'equal'],
    ['Seconds in a generation', sweep.generationSeconds],
    ['Seconds without an exchange that end a partnership', sweep.timeoutSeconds],
    ['Mutation rate', sweep.mutationRate],
    ['Gift benefit and cost', `${sweep.rules.benefit} and ${sweep.rules.cost}`],
    ['Killer gains', sweep.axes.killerGain.join(', ')],
    ['Mean partnership seconds', sweep.axes.meanPartnershipSeconds.join(', ')],
  ];
  return (
    <details className="card run-details">
      <summary>Run details: how this sweep was made</summary>
      <dl className="detail-list">
        {rows.map(([name, value]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>{String(value)}</dd>
          </div>
        ))}
      </dl>
      {sweep.config ? (
        <>
          <h4>Configuration</h4>
          <pre className="config-json">{JSON.stringify(sweep.config, null, 2)}</pre>
        </>
      ) : null}
    </details>
  );
}
