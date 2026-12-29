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
function graph(frame: Frame) {
  const units: Unit[] = [];
  function add(
    name: string,
    x: number,
    z: number,
    color: string,
    down = false,
  ) {
    const unit = { name, x, z, color: down ? red : color, down };
    units.push(unit);
    return unit;
  }
  const client = add("Clients", -8, 0, teal),
    gateway = add("Gateway", -5.15, 0, blue),
    balancer = add("Balancer", -2.35, 0, blue);
  const apps = frame.Nodes.map((node, i) =>
    add(
      node.Name,
      0.9,
      (i - (frame.Nodes.length - 1) / 2) * 4.49,
      node.P95 > 250 ? "#fbbf24" : blue,
      !node.Healthy,
    ),
  );
  const redis = add("Redis", 4.6, -4.49, "#ff6e5d", frame.Fault === "redis"),
    postgres = add("PostgreSQL", 4.6, 0, teal),
    broker = add("RabbitMQ", 4.6, 4.49, purple),
    worker = add("Workers", 8, 3, purple, frame.Fault === "pause");
  const links: Link[] = [];
  function join(a: Unit, b: Unit, flow: number) {
    links.push({
      a,
      b,
      flow: a.down || b.down || !running(frame) ? 0 : flow,
      color: a.down || b.down ? "#4a3744" : b.color,
    });
  }
  const rate = frame.Current;
  join(client, gateway, rate);
  join(gateway, balancer, rate);
  apps.forEach((app, i) => {
    const sample = frame.Events.filter((event) => event.Node === app.name);
    join(balancer, app, sample.length);
    join(app, postgres, sample.filter((event) => event.DB > 0).length);
    if (frame.Config.Cache || i === 0)
      join(app, redis, sample.filter((event) => event.Cache > 0).length);
  });
  join(postgres, broker, frame.Config.Method === "queue" ? rate : 0);
  join(broker, worker, frame.Pending);
  join(worker, postgres, frame.Pending);
  return { units, links };
}
type Graph = ReturnType<typeof graph>;
function Device({ unit, depth }: { unit: Unit; depth: number }) {
  const { selected, pick } = useView();
  const [hover, setHover] = useState(false);
  const color = unit.color,
    active = selected === unit.name;
  return (
    <group
      position={[unit.x, 0, unit.z]}
      onPointerOver={(event) => {
        event.stopPropagation();
        setHover(true);
      }}
      onPointerOut={() => setHover(false)}
      onClick={(event) => {
        event.stopPropagation();
        pick(unit.name);
      }}
    >
      <group scale={hover ? 0.95 : 0.885}>
        <Hardware
          name={unit.name}
          active={active || hover}
          accent={color}
          down={unit.down}
          depth={depth}
        />
      </group>
      <Html center position={[0, 0, 1.65]} zIndexRange={[3, 0]}>
        <button
          className={"label " + (active ? "selected" : "")}
          onClick={() => pick(unit.name)}
        >
          <i
            style={{
              background: unit.down
                ? red
                : unit.name.startsWith("app-")
                  ? "#34d399"
                  : color,
            }}
          />
          {unit.name}
          {unit.name === "RabbitMQ" && depth ? " · " + depth : ""}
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
      links.map((link) => ({
        link,
        curve: route(link),
        tint: new THREE.Color(link.color).lerp(
          new THREE.Color("#ffffff"),
          0.34,
        ),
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
    let instanceIndex = 0;
    for (const { link, curve, tint } of paths) {
      const packetCount = Math.min(4, Math.ceil(Math.sqrt(link.flow) * 0.52));
      for (let j = 0; j < packetCount; j++) {
        curve.getPointAt((phase.current + j / packetCount) % 1, obj.position);
        obj.position.y = 0.072;
        obj.updateMatrix();
        ref.current.setMatrixAt(instanceIndex, obj.matrix);
        ref.current.setColorAt(instanceIndex++, tint);
      }
    }
    ref.current.count = instanceIndex;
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
    const activeCamera = camera.current,
      controls = control.current;
    if (!moving.current || !activeCamera || !controls) return;
    const delta = window.matchMedia("(prefers-reduced-motion: reduce)").matches
      ? 1
      : 1 - Math.exp(-9 * dt);
    const targetZoom = zoom * (focus ? 1.55 : 1);
    activeCamera.position.lerp(eye, delta);
    controls.target.lerp(dest, delta);
    activeCamera.zoom = THREE.MathUtils.lerp(
      activeCamera.zoom,
      targetZoom,
      delta,
    );
    activeCamera.updateProjectionMatrix();
    controls.update();
    if (
      activeCamera.position.distanceTo(eye) < 0.008 &&
      Math.abs(activeCamera.zoom - targetZoom) < 0.05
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
  const apps = units.filter((unit) => unit.name.startsWith("app-"));
  units.forEach((unit, i) => {
    const j = apps.indexOf(unit);
    if (i < 3) positions.set(unit.name, [16 + i * 34, 11]);
    else if (j !== -1)
      positions.set(unit.name, [50 + 34 * (j - (apps.length - 1) / 2), 40]);
    else if (unit.name === "Workers") positions.set(unit.name, [50, 92]);
    else positions.set(unit.name, [16 + 34 * (i - apps.length - 3), 67]);
  });
  return (
    <div className="plan">
      <svg viewBox="0 0 100 100" preserveAspectRatio="none">
        {links.map(({ a, b, color, flow }, index) => {
          const [x, y] = positions.get(a.name)!,
            [tx, ty] = positions.get(b.name)!;
          const d =
            y === ty
              ? `M${x} ${y}H${tx}`
              : `M${x} ${y} C${x} ${(y + ty) / 2} ${tx} ${(y + ty) / 2} ${tx} ${ty}`;
          return (
            <path
              key={index}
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
      {units.map((unit) => {
        const [x, y] = positions.get(unit.name)!,
          Icon = symbols[unit.name] ?? Server;
        return (
          <button
            key={unit.name}
            onClick={() => pick(unit.name)}
            className={selected === unit.name ? "selected" : ""}
            style={{ left: x + "%", top: y + "%" }}
          >
            <Icon style={{ color: unit.color }} />
            {unit.name}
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
  const [pausedFrame, setPausedFrame] = useState<Frame | null>(null),
    [focus, setFocus] = useState(""),
    [reset, setReset] = useState(0);
  const displayedFrame = pausedFrame ?? frame;
  const topology = useMemo(() => graph(displayedFrame), [displayedFrame]);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (
      window.matchMedia("(max-width: 650px), (prefers-reduced-motion: reduce)")
        .matches &&
      !useView.getState().flat
    )
      toggle();
  }, [toggle]);
  const plan = <Plan {...topology} />;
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
            title={pausedFrame ? "Resume visualization" : "Pause visualization"}
            onClick={() => setPausedFrame(pausedFrame ? null : frame)}
          >
            {pausedFrame ? <Play /> : <Pause />}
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
                focus={topology.units.find((unit) => unit.name === focus)}
              />
              <ambientLight intensity={1.65} />
              <directionalLight position={[-3, 9, 6]} intensity={2.4} />
              <directionalLight
                position={[6, 5, -4]}
                color="#79b3ff"
                intensity={1.6}
              />

              {topology.links.map((link, index) => (
                <Line
                  key={index}
                  points={route(link).getPoints(30)}
                  color={link.color}
                  lineWidth={link.flow ? 1.8 : 1.35}
                  transparent
                  opacity={link.flow ? 0.9 : 0.46}
                />
              ))}
              {topology.units.map((unit) => (
                <Device
                  key={unit.name}
                  unit={unit}
                  depth={displayedFrame.Pending}
                />
              ))}
              <Packets links={topology.links} paused={!!pausedFrame} />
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
          {pausedFrame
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
            {topology.units.some((unit) => unit.name === selected)
              ? selected
              : "Gateway"}
            <ArrowDown />
          </button>
        )}
      </footer>
    </section>
  );
}
