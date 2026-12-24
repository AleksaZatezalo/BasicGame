// The three settings of a sweep that are not axes of its grid. They hold for every cell of the sweep:
//
//   killing         true, or false: every strategy's kill becomes "never", and nothing else changes
//   startingShares  [{ name, share }]: the strategies of the sweep and what each starts with. Only these can be born by mutation,
//                   because a run knows no others, and the neutral baseline is one over how many there are
//   giftBenefit     what a gift is worth to the player who receives it
//
// They act by changing the engine and experiment configs that a run is given, so a worker needs to know nothing about them. A sweep
// with every setting at its default stores no `settings`, and so has the config and the hash that it had before settings existed;
// any other sweep stores all three. A config without `settings` is read as one with the defaults.

const TOLERANCE = 1e-9;
const equalShares = (names) => names.map((name) => ({ name, share: 1 / names.length }));

/** Check starting shares (weights: 45, 45, 10 is 0.45, 0.45, 0.1) and put them in the order of the strategies, adding up to 1. */
function checkShares(list, known) {
  if (!Array.isArray(list) || list.length === 0) throw new Error("startingShares needs at least one strategy");
  for (const { name, share } of list) {
    if (!known.includes(name)) throw new Error(`startingShares: there is no strategy called ${name}: they are ${known.join(", ")}`);
    if (typeof share !== "number" || !Number.isFinite(share) || share <= 0) throw new Error(`startingShares: the share of ${name} must be a number above 0`);
  }
  if (new Set(list.map((s) => s.name)).size !== list.length) throw new Error("startingShares names a strategy twice");
  const total = list.reduce((sum, s) => sum + s.share, 0);
  const scale = Math.abs(total - 1) < TOLERANCE ? 1 : total; // shares that add up already are kept to the last digit
  return known.filter((name) => list.some((s) => s.name === name)).map((name) => ({ name, share: list.find((s) => s.name === name).share / scale }));
}

/**
 * Apply settings (any left out, or null, is the default) to the configs of a sweep. Returns { settings, isDefault, engine, experiment }:
 * all three settings, whether they are all the defaults, and the configs to run with.
 */
export function applySettings(given, engine, experiment) {
  const { killing = null, startingShares = null, giftBenefit = null, ...unknown } = given ?? {};
  if (Object.keys(unknown).length > 0) throw new Error(`no setting called ${Object.keys(unknown).join(", ")}`);
  if (killing !== null && typeof killing !== "boolean") throw new Error("killing must be true or false");
  if (giftBenefit !== null && (typeof giftBenefit !== "number" || !Number.isFinite(giftBenefit) || giftBenefit <= 0)) throw new Error("giftBenefit must be a number above 0");

  const known = Object.keys(experiment.strategies);
  const usual = equalShares(known);
  const settings = {
    killing: killing ?? experiment.settings.killing,
    startingShares: startingShares === null ? usual : checkShares(startingShares, known),
    giftBenefit: giftBenefit ?? engine.eject.giftBenefit,
  };
  const everyoneEqually = settings.startingShares.length === known.length && settings.startingShares.every((s, k) => Math.abs(s.share - usual[k].share) < TOLERANCE);
  if (everyoneEqually) settings.startingShares = usual;
  const isDefault = settings.killing === experiment.settings.killing && everyoneEqually && settings.giftBenefit === engine.eject.giftBenefit;

  const strategies = Object.fromEntries(settings.startingShares.map(({ name }) => [name, settings.killing ? experiment.strategies[name] : { ...experiment.strategies[name], kill: "never" }]));
  return {
    settings,
    isDefault,
    engine: { ...engine, eject: { ...engine.eject, giftBenefit: settings.giftBenefit } },
    experiment: { ...experiment, strategies },
  };
}

/** The settings a stored sweep was run with, whether or not it is from before they existed. */
export const settingsOf = (config) =>
  config.settings ?? { killing: true, startingShares: equalShares(config.experiment.strategies.map((s) => s.name)), giftBenefit: config.engine.eject.giftBenefit };

/** Settings in words, for a person. */
export const settingsText = ({ killing, startingShares, giftBenefit }) =>
  `killing ${killing ? "on" : "off"}, starting shares ${startingShares.map((s) => `${s.name} ${Number((100 * s.share).toFixed(1))}%`).join(", ")}, gift benefit ${giftBenefit}`;
