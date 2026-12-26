"use client";

import { useRef, useState, type CSSProperties, type PointerEvent } from "react";
import styles from "./landing.module.css";
import { AMPERSAND, type GlyphPoint } from "./landingAmpersand";

type Contour = readonly GlyphPoint[];

/** How close, in drawing units, the pointer must be to pick a point up. */
const REACH = 34;

const around = (contour: Contour, index: number) =>
  contour[(index + contour.length) % contour.length];

/** A TrueType contour as an SVG path. Every contour here starts on the curve. */
function toPath(contour: Contour) {
  let path = `M${contour[0][0]} ${contour[0][1]}`;
  for (let index = 1; index <= contour.length; index += 1) {
    const [x, y, onCurve] = around(contour, index);
    if (onCurve) {
      if (around(contour, index - 1)[2]) path += `L${x} ${y}`;
      continue;
    }
    const [nextX, nextY, nextOnCurve] = around(contour, index + 1);
    path += nextOnCurve
      ? `Q${x} ${y} ${nextX} ${nextY}`
      : `Q${x} ${y} ${(x + nextX) / 2} ${(y + nextY) / 2}`;
  }
  return `${path}Z`;
}

/** Moves a point. One on the curve takes its two handles along, as in the editor. */
function movePoint(contour: Contour, index: number, dx: number, dy: number): Contour {
  const { length } = contour;
  const isAnchor = contour[index][2] === 1;
  return contour.map((point, position) => {
    const isNeighbor =
      position === (index + 1) % length || position === (index - 1 + length) % length;
    const moves = position === index || (isAnchor && isNeighbor && point[2] === 0);
    return moves ? ([point[0] + dx, point[1] + dy, point[2]] as const) : point;
  });
}

/** The logo with its ampersand open for editing: every point can be dragged. */
export default function LandingLogo() {
  const [contours, setContours] = useState(AMPERSAND);
  const [active, setActive] = useState<{ contour: number; point: number } | null>(null);
  const svg = useRef<SVGSVGElement>(null);
  const dragFrom = useRef<{ x: number; y: number } | null>(null);

  const locate = (event: PointerEvent) => {
    const matrix = svg.current?.getScreenCTM();
    if (!matrix) return null;
    const { x, y } = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
    return { x, y };
  };

  const nearest = ({ x, y }: { x: number; y: number }) => {
    let best: { contour: number; point: number } | null = null;
    let shortest = REACH;
    contours.forEach((contour, contourIndex) =>
      contour.forEach(([px, py], pointIndex) => {
        const distance = Math.hypot(px - x, py - y);
        if (distance >= shortest) return;
        shortest = distance;
        best = { contour: contourIndex, point: pointIndex };
      }),
    );
    return best;
  };

  const onPointerMove = (event: PointerEvent<SVGGElement>) => {
    const at = locate(event);
    if (!at) return;
    const from = dragFrom.current;
    if (!from || !active) {
      setActive(nearest(at));
      return;
    }
    dragFrom.current = at;
    setContours((current) =>
      current.map((contour, index) =>
        index === active.contour
          ? movePoint(contour, active.point, at.x - from.x, at.y - from.y)
          : contour,
      ),
    );
  };

  const release = () => {
    dragFrom.current = null;
    setActive(null);
  };

  return (
    <div className={styles.logo}>
      <svg
        ref={svg}
        viewBox="0 0 1656 330"
        role="img"
        aria-label="The name Olive & Rye in italic letters, with the points of the ampersand showing"
      >
        <image href="/landing/uses/olive-rye.svg" width="1656" height="330" />
        <g
          className={styles.glyph}
          data-near={active ? "" : undefined}
          onPointerDown={(event) => {
            const at = locate(event);
            const point = at && nearest(at);
            if (!point) return;
            event.currentTarget.setPointerCapture(event.pointerId);
            dragFrom.current = at;
            setActive(point);
          }}
          onPointerMove={onPointerMove}
          onPointerUp={release}
          onPointerCancel={release}
          onPointerLeave={() => {
            if (!dragFrom.current) setActive(null);
          }}
        >
          <rect x="780" y="0" width="360" height="330" fill="transparent" />
          <path className={styles.inside} d={contours.map(toPath).join("")} />
          {contours.map((contour, index) => (
            <path key={index} className={styles.outline} d={toPath(contour)} pathLength={1} />
          ))}
          {contours.map((contour, contourIndex) =>
            contour.map(([x, y, onCurve], index) => {
              const isActive = active?.contour === contourIndex && active.point === index;
              const anchor = [index - 1, index + 1]
                .map((position) => around(contour, position))
                .find((point) => point[2] === 1);
              return (
                <g
                  key={`${contourIndex}-${index}`}
                  className={styles.point}
                  data-active={isActive ? "" : undefined}
                  style={{ "--i": contourIndex * 66 + index } as CSSProperties}
                >
                  {onCurve ? (
                    <rect x={x - 4} y={y - 4} width="8" height="8" />
                  ) : (
                    <>
                      {anchor ? <path d={`M${x} ${y}L${anchor[0]} ${anchor[1]}`} /> : null}
                      <circle cx={x} cy={y} r="3.2" />
                    </>
                  )}
                </g>
              );
            }),
          )}
        </g>
      </svg>
      {contours === AMPERSAND ? null : (
        <button type="button" onClick={() => setContours(AMPERSAND)}>
          Reset
        </button>
      )}
    </div>
  );
}
