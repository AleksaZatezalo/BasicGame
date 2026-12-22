import { memo, useId, useRef } from 'react';
import { attrsOf, patternAttrs, patternLine } from '../../lab/svg.js';

// Draws a scene (see lab/svg.js). A group with a `hit` is a button: it can be clicked, reached with Tab and used with Enter or
// Space, and it says in words what it shows. A scene with none is a picture, with its title and description for a screen reader.

function Items({ items, nav }) {
  return items.map((item, i) => <Item key={i} item={item} nav={nav} />);
}

const ARROWS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

function Hit({ item, nav }) {
  const box = item.items.find((i) => i.t === 'rect');
  const centre = box ? [box.x + box.w / 2, box.y + box.h / 2] : null;
  const activate = () => nav.onHit?.(item.hit.id);
  return (
    <g
      {...attrsOf(item)}
      ref={(node) => nav.register(item.hit.id, node, centre)}
      className="scene-hit"
      role="button"
      tabIndex={0}
      aria-label={item.hit.label}
      onClick={activate}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          activate();
        } else if (ARROWS[event.key] && centre) {
          const next = nav.neighbour(centre, ARROWS[event.key]);
          if (next) {
            event.preventDefault();
            next.focus();
          }
        }
      }}
    >
      {item.title ? <title>{item.title}</title> : null}
      <Items items={item.items} nav={nav} />
      {box ? (
        <>
          <rect className="scene-ring" x={box.x} y={box.y} width={box.w} height={box.h} />
          <rect className="scene-ring-inner" x={box.x + 3} y={box.y + 3} width={box.w - 6} height={box.h - 6} />
        </>
      ) : null}
    </g>
  );
}

function Item({ item, nav }) {
  const title = item.title ? <title>{item.title}</title> : null;
  switch (item.t) {
    case 'g':
      if (item.hit) return <Hit item={item} nav={nav} />;
      return (
        <g {...attrsOf(item)}>
          {title}
          <Items items={item.items} nav={nav} />
        </g>
      );
    case 'text':
      return (
        <text {...attrsOf(item)}>
          {title}
          {item.text}
        </text>
      );
    case 'rect':
      return <rect {...attrsOf(item)}>{title}</rect>;
    case 'line':
      return <line {...attrsOf(item)}>{title}</line>;
    case 'path':
      return <path {...attrsOf(item)}>{title}</path>;
    case 'circle':
      return <circle {...attrsOf(item)}>{title}</circle>;
    default:
      return null;
  }
}

const MIN_SCALE = 0.8; // a chart is drawn smaller than it was made, to fit, down to this; narrower than that it scrolls sideways, rather than its text becoming too small to read

const interactive = (items) => items.some((item) => (item.t === 'g' && (item.hit || interactive(item.items))) || false);

function SceneSvg({ scene, onHit }) {
  const id = useId();
  // The arrow keys move between the buttons of a grid: to the nearest one in that direction, preferring the one straight ahead
  const nodes = useRef(new Map());
  const nav = {
    onHit,
    register: (key, node, centre) => (node ? nodes.current.set(key, { node, centre }) : nodes.current.delete(key)),
    neighbour(from, [dx, dy]) {
      let nearest = null;
      for (const { node, centre } of nodes.current.values()) {
        const along = (centre[0] - from[0]) * dx + (centre[1] - from[1]) * dy;
        const across = Math.abs((centre[0] - from[0]) * dy) + Math.abs((centre[1] - from[1]) * dx);
        if (along <= 1) continue;
        const cost = along + 3 * across;
        if (!nearest || cost < nearest.cost) nearest = { cost, node };
      }
      return nearest?.node ?? null;
    },
  };
  const titleId = `${id}-title`;
  const descId = `${id}-desc`;
  return (
    <svg
      className="scene"
      viewBox={`0 0 ${scene.width} ${scene.height}`}
      width={scene.width}
      height={scene.height}
      style={{ maxWidth: scene.width, minWidth: Math.round(scene.width * MIN_SCALE) }}
      role={interactive(scene.items) ? 'group' : 'img'}
      aria-labelledby={titleId}
      aria-describedby={descId}
    >
      <title id={titleId}>{scene.title}</title>
      <desc id={descId}>{scene.desc}</desc>
      {scene.defs?.length ? (
        <defs>
          {scene.defs.map((d) => (
            <pattern key={d.id} {...patternAttrs(d)}>
              <line {...patternLine(d)} />
            </pattern>
          ))}
        </defs>
      ) : null}
      <Items items={scene.items} nav={nav} />
    </svg>
  );
}

export default memo(SceneSvg);
