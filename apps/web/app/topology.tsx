"use client";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import {
  Html,
  Line,
  OrbitControls,
  OrthographicCamera,
} from "@react-three/drei";
import {
  Component,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import * as THREE from "three";
import {
  Focus,
  Maximize,
  Pause,
  Play,
  RotateCcw,
  Box,
  Network,
  Monitor,
  ShieldCheck,
  Server,
  Database,
  Workflow,
  Layers3,
  Cpu,
  Cable,
  ArrowDown,
  Layers2,
  Map as MapIcon,
} from "lucide-react";
import { useView, running, type Frame } from "./model";
import { Hardware } from "./hardware";

type Unit = {
  name: string;
  x: number;
  z: number;
  color: string;
  down: boolean;
};
type Link = { a: Unit; b: Unit; flow: number; color: string };
const blue = "#609fff",
  teal = "#22d3ee",
  purple = "#a78bfa",
  red = "#f87171";
function graph(f: Frame) {
  const units: Unit[] = [];
  function add(
    name: string,
    x: number,
    z: number,
    color: string,
    down = false,
  ) {
    const u = { name, x, z, color: down ? red : color, down };
    units.push(u);
    return u;
  }
  const client = add("Clients", -8, 0, teal),
    api = add("Gateway", -5.15, 0, blue),
    lb = add("Balancer", -2.35, 0, blue);
  const apps = f.Nodes.map((n, i) =>
    add(
      n.Name,
      0.9,
      (i - (f.Nodes.length - 1) / 2) * 4.49,
      n.P95 > 250 ? "#fbbf24" : blue,
      !n.Healthy,
    ),
  );
  const redis = add("Redis", 4.6, -4.49, "#ff6e5d", f.Fault === "redis"),
    pg = add("PostgreSQL", 4.6, 0, teal),
    mq = add("RabbitMQ", 4.6, 4.49, purple),
    worker = add("Workers", 8, 3, purple, f.Fault === "pause");
  const links: Link[] = [];
  function join(a: Unit, b: Unit, n: number) {
    links.push({
      a,
      b,
      flow: a.down || b.down || !running(f) ? 0 : n,
      color: a.down || b.down ? "#4a3744" : b.color,
    });
  }
  const rate = f.Current;
  join(client, api, rate);
  join(api, lb, rate);
  apps.forEach((a, i) => {
    const sample = f.Events.filter((e) => e.Node === a.name);
    join(lb, a, sample.length);
    join(a, pg, sample.filter((e) => e.DB > 0).length);
    if (f.Config.Cache || i === 0)
      join(a, redis, sample.filter((e) => e.Cache > 0).length);
  });
  join(pg, mq, f.Config.Method === "queue" ? rate : 0);
  join(mq, worker, f.Pending);
  join(worker, pg, f.Pending);
  return { units, links };
}
type Graph = ReturnType<typeof graph>;
function Device({ u, depth }: { u: Unit; depth: number }) {
  const { selected, pick } = useView();
  const [hover, set] = useState(false);
  const c = u.color,
    active = selected === u.name;
  return (
    <group
      position={[u.x, 0, u.z]}
      onPointerOver={(e) => {
        e.stopPropagation();
        set(true);
      }}
      onPointerOut={() => set(false)}
      onClick={(e) => {
        e.stopPropagation();
        pick(u.name);
      }}
    >
      <group scale={hover ? 0.95 : 0.885}>
        <Hardware
          name={u.name}
          active={active || hover}
          accent={c}
          down={u.down}
          depth={depth}
        />
      </group>
      <Html center position={[0, 0, 1.65]} zIndexRange={[3, 0]}>
        <button
          className={"label " + (active ? "selected" : "")}
          onClick={() => pick(u.name)}
        >
          <i
            style={{
              background: u.down
                ? red
                : u.name.startsWith("app-")
                  ? "#34d399"
                  : c,
            }}
          />
          {u.name}
          {u.name === "RabbitMQ" && depth ? " · " + depth : ""}
        </button>
      </Html>
    </group>
  );
}
function route({ a, b }: Link) {
  const p = (x: number, z: number) => new THREE.Vector3(x, 0.035, z);
  const path = new THREE.CubicBezierCurve3(
    p(a.x, a.z),
    p(a.x + (b.x - a.x) * 0.61, a.z),
    p(b.x - (b.x - a.x) * 0.6, b.z),
    p(b.x, b.z),
  );
  return path;
}
function Packets({ links, paused }: { links: Link[]; paused: boolean }) {
  const ref = useRef<THREE.InstancedMesh>(null),
    phase = useRef(0);
  const paths = useMemo(
    () =>
      links.map((l) => ({
        l,
        curve: route(l),
        tint: new THREE.Color(l.color).lerp(new THREE.Color("#ffffff"), 0.34),
      })),
    [links],
  );
  const object = useRef(new THREE.Object3D());
  const measure = useView((s) => s.measure);
  const counter = useRef({ elapsed: 0, frames: 0 });
  useFrame((_, dt) => {
    const obj = object.current;
    const count = counter.current;
    count.elapsed += dt;
    count.frames++;
    if (count.elapsed >= 1) {
      measure(Math.round(count.frames / count.elapsed));
      count.elapsed = 0;
      count.frames = 0;
    }
    if (!ref.current) return;
    if (!paused) phase.current += dt * 0.63;
    let n = 0;
    for (const { l, curve, tint } of paths) {
      const k = Math.min(4, Math.ceil(Math.sqrt(l.flow) * 0.52));
      for (let j = 0; j < k; j++) {
        curve.getPointAt((phase.current + j / k) % 1, obj.position);
        obj.position.y = 0.072;
        obj.updateMatrix();
        ref.current.setMatrixAt(n, obj.matrix);
        ref.current.setColorAt(n++, tint);
      }
    }
    ref.current.count = n;
    ref.current.instanceMatrix.needsUpdate = true;
    if (ref.current.instanceColor) ref.current.instanceColor.needsUpdate = true;
  });
  return (
    <instancedMesh
      ref={ref}
      args={[undefined, undefined, 144]}
      frustumCulled={false}
    >
      <sphereGeometry args={[0.066, 8, 6]} />
      <meshBasicMaterial />
    </instancedMesh>
  );
}
function Rig({ focus, reset }: { focus?: Unit; reset: number }) {
  const { width, height } = useThree((s) => s.size);
  const zoom = Math.min(width / 19.7, height / 10.65);
  const x = focus?.x ?? 0,
    z = focus?.z ?? 0;
  const control = useRef<React.ComponentRef<typeof OrbitControls>>(null);
  const camera = useRef<THREE.OrthographicCamera>(null);
  const moving = useRef(false);
  const dest = useMemo(() => new THREE.Vector3(x, 0, z), [x, z]);
  const eye = useMemo(() => new THREE.Vector3(x, 16, z + 19), [x, z]);
  useEffect(() => {
    moving.current = true;
  }, [x, z, reset, zoom]);
  useFrame((_, dt) => {
    const c = camera.current,
      o = control.current;
    if (!moving.current || !c || !o) return;
    const delta = window.matchMedia("(prefers-reduced-motion: reduce)").matches
      ? 1
      : 1 - Math.exp(-9 * dt);
    const targetZoom = zoom * (focus ? 1.55 : 1);
    c.position.lerp(eye, delta);
    o.target.lerp(dest, delta);
    c.zoom = THREE.MathUtils.lerp(c.zoom, targetZoom, delta);
    c.updateProjectionMatrix();
    o.update();
    if (
      c.position.distanceTo(eye) < 0.008 &&
      Math.abs(c.zoom - targetZoom) < 0.05
    )
      moving.current = false;
  });
  return (
    <>
      <OrthographicCamera
        ref={camera}
        makeDefault
        position={[0, 16, 19]}
        zoom={zoom}
        near={0.1}
        far={90}
      />
      <OrbitControls
        ref={control}
        makeDefault
        enableDamping
        minZoom={zoom * 0.6}
        maxZoom={zoom * 3}
        maxPolarAngle={1.4}
        onStart={() => {
          moving.current = false;
        }}
      />
    </>
  );
}
const symbols: Record<string, typeof Server> = {
  Clients: Monitor,
  Gateway: ShieldCheck,
  Balancer: Workflow,
  Redis: Layers2,
  PostgreSQL: Database,
  RabbitMQ: Layers3,
  Workers: Cpu,
};
function Plan({ units, links }: Graph) {
  const { pick, selected } = useView();
  const positions = new Map<string, [number, number]>();
  const apps = units.filter((u) => u.name.startsWith("app-"));
  units.forEach((u, i) => {
    const j = apps.indexOf(u);
    if (i < 3) positions.set(u.name, [16 + i * 34, 11]);
    else if (j !== -1)
      positions.set(u.name, [50 + 34 * (j - (apps.length - 1) / 2), 40]);
    else if (u.name === "Workers") positions.set(u.name, [50, 92]);
    else positions.set(u.name, [16 + 34 * (i - apps.length - 3), 67]);
  });
  return (
    <div className="plan">
      <svg viewBox="0 0 100 100" preserveAspectRatio="none">
        {links.map(({ a, b, color, flow }, i) => {
          const [x, y] = positions.get(a.name)!,
            [tx, ty] = positions.get(b.name)!;
          const d =
            y === ty
              ? `M${x} ${y}H${tx}`
              : `M${x} ${y} C${x} ${(y + ty) / 2} ${tx} ${(y + ty) / 2} ${tx} ${ty}`;
          return (
            <path
              key={i}
              d={d}
              fill="none"
              stroke={color}
              strokeWidth={flow ? 1.8 : 1.3}
              vectorEffect="non-scaling-stroke"
              opacity={flow ? 1 : 0.5}
              strokeDasharray={flow ? "5 3" : undefined}
            />
          );
        })}
      </svg>
      {units.map((u) => {
        const [x, y] = positions.get(u.name)!,
          Icon = symbols[u.name] ?? Server;
        return (
          <button
            key={u.name}
            onClick={() => pick(u.name)}
            className={selected === u.name ? "selected" : ""}
            style={{ left: x + "%", top: y + "%" }}
          >
            <Icon style={{ color: u.color }} />
            {u.name}
          </button>
        );
      })}
    </div>
  );
}
class Fallback extends Component<{ children: ReactNode; plan: ReactNode }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? this.props.plan : this.props.children;
  }
}
export default function Topology({
  frame,
  inspectable,
}: {
  frame: Frame;
  inspectable: boolean;
}) {
  const { selected, flat, toggle, fps } = useView();
  const [held, hold] = useState<Frame | null>(null),
    [focus, setFocus] = useState(""),
    [reset, setReset] = useState(0);
  const f = held ?? frame;
  const g = useMemo(() => graph(f), [f]);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (
      window.matchMedia("(max-width: 650px), (prefers-reduced-motion: reduce)")
        .matches &&
      !useView.getState().flat
    )
      toggle();
  }, [toggle]);
  const plan = <Plan {...g} />;
  return (
    <section ref={root} className="map" id="topology">
      <div className="mapbar">
        <strong>
          <Network />
          System topology
        </strong>
        <small>{flat ? "2D" : fps ? fps + " FPS" : "3D"}</small>
        <div className="actions">
          <button title="Toggle 2D / 3D" onClick={toggle}>
            {flat ? (
              <>
                <Box />
                3D
              </>
            ) : (
              <>
                <MapIcon />
                2D
              </>
            )}
          </button>
          {!flat && (
            <>
              <button
                title="Focus selection"
                onClick={() => {
                  setFocus(selected);
                  setReset((v) => v + 1);
                }}
              >
                <Focus />
              </button>
              <button
                title="Reset camera"
                onClick={() => {
                  setFocus("");
                  setReset((v) => v + 1);
                }}
              >
                <RotateCcw />
              </button>
            </>
          )}
          <button
            title={held ? "Resume visualization" : "Pause visualization"}
            onClick={() => hold(held ? null : frame)}
          >
            {held ? <Play /> : <Pause />}
          </button>
          <button
            title="Fullscreen"
            onClick={() =>
              document.fullscreenElement
                ? document.exitFullscreen()
                : root.current?.requestFullscreen()
            }
          >
            <Maximize />
          </button>
        </div>
      </div>
      <div className="scene">
        {flat ? (
          plan
        ) : (
          <Fallback plan={plan}>
            <Canvas dpr={[1, 1.5]} gl={{ antialias: true, alpha: true }}>
              <Rig
                reset={reset}
                focus={g.units.find((u) => u.name === focus)}
              />
              <ambientLight intensity={1.65} />
              <directionalLight position={[-3, 9, 6]} intensity={2.4} />
              <directionalLight
                position={[6, 5, -4]}
                color="#79b3ff"
                intensity={1.6}
              />

              {g.links.map((l, i) => (
                <Line
                  key={i}
                  points={route(l).getPoints(30)}
                  color={l.color}
                  lineWidth={l.flow ? 1.8 : 1.35}
                  transparent
                  opacity={l.flow ? 0.9 : 0.46}
                />
              ))}
              {g.units.map((u) => (
                <Device key={u.name} u={u} depth={f.Pending} />
              ))}
              <Packets links={g.links} paused={!!held} />
            </Canvas>
          </Fallback>
        )}
      </div>
      <footer>
        <span>
          <i />
          Application
        </span>
        <span>
          <i style={{ background: teal }} />
          Data
        </span>
        <span>
          <i style={{ background: purple }} />
          Queue
        </span>
        <small>
          <Cable />
          {held
            ? "Paused"
            : flat
              ? "Logical routes"
              : "Sampled traffic · drag to orbit"}
        </small>
        {inspectable && (
          <button
            type="button"
            className="jump"
            onClick={() =>
              document
                .getElementById("inspector")
                ?.scrollIntoView({ block: "start" })
            }
          >
            Inspect{" "}
            {g.units.some((u) => u.name === selected) ? selected : "Gateway"}
            <ArrowDown />
          </button>
        )}
      </footer>
    </section>
  );
}
