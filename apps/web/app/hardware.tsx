import { RoundedBox, Line } from "@react-three/drei";
import * as THREE from "three";
import { useMemo } from "react";
type XYZ = [number, number, number];
const body = "#182437",
  cover = "#405773",
  edge = "#8295af",
  black = "#07111f";
function Case({
  at,
  dimensions,
  color,
  r = 0.045,
}: {
  at: XYZ;
  dimensions: XYZ;
  color: string;
  r?: number;
}) {
  return (
    <RoundedBox
      position={at}
      args={dimensions}
      radius={r}
      smoothness={1}
      bevelSegments={1}
    >
      <meshStandardMaterial color={color} roughness={0.55} metalness={0.29} />
    </RoundedBox>
  );
}
function Detail({
  at,
  dimensions,
  color,
}: {
  at: XYZ;
  dimensions: XYZ;
  color: string;
}) {
  return (
    <mesh position={at}>
      <boxGeometry args={dimensions} />
      <meshBasicMaterial color={color} />
    </mesh>
  );
}
function Rack({ accent, down }: { accent: string; down: boolean }) {
  return (
    <>
      {[0, 1, 2].map((i) => (
        <group key={i} position={[0, 0.39 + i * 0.36, 0]}>
          <Case
            dimensions={[1.54, 0.33, 1.18]}
            color={i === 2 ? cover : body}
            at={[0, 0, 0]}
          />
          <Detail
            dimensions={[1.43, 0.235, 0.03]}
            color={black}
            at={[0, 0, 0.59]}
          />
          <Detail
            dimensions={[1.34, 0.023, 0.024]}
            color={accent}
            at={[0, -0.113, 0.615]}
          />
          {[-0.55, -0.43, -0.31, -0.19, -0.07, 0.05].map((x) => (
            <Detail
              key={x}
              dimensions={[0.067, 0.1, 0.025]}
              at={[x, 0, 0.61]}
              color="#43536f"
            />
          ))}
          <Detail
            dimensions={[0.18, 0.06, 0.03]}
            color={accent}
            at={[0.34, 0, 0.608]}
          />
          <Detail
            dimensions={[0.087, 0.075, 0.03]}
            color={down ? "#ff5164" : "#52ffc2"}
            at={[0.569, 0, 0.608]}
          />
          <Detail
            dimensions={[0.02, 0.08, 0.73]}
            at={[0.775, 0, 0]}
            color={i === 2 ? body : cover}
          />
        </group>
      ))}
      {[0, 0.13, 0.26, 0.39, 0.52].map((x) => (
        <Detail
          key={x}
          at={[x - 0.52, 1.28, 0]}
          dimensions={[0.067, 0.012, 0.64]}
          color="#30425b"
        />
      ))}
      <Detail
        at={[0.485, 1.284, 0.34]}
        dimensions={[0.26, 0.013, 0.085]}
        color={accent}
      />
    </>
  );
}
function Database({ accent }: { accent: string }) {
  return (
    <>
      {[0, 1, 2].map((i) => (
        <group key={i} position={[0, 0.44 + i * 0.39, 0]}>
          <mesh>
            <cylinderGeometry args={[0.69, 0.69, 0.34, 40]} />
            <meshStandardMaterial
              color={i === 2 ? "#2587ba" : "#145079"}
              roughness={0.4}
              metalness={0.28}
            />
          </mesh>
          <mesh position={[0, -0.148, 0]}>
            <cylinderGeometry args={[0.704, 0.704, 0.039, 40]} />
            <meshBasicMaterial color={accent} />
          </mesh>
          <Detail
            at={[0, 0, 0.693]}
            dimensions={[0.18, 0.042, 0.023]}
            color="#bcf7ff"
          />
        </group>
      ))}
      <mesh position={[0, 1.4, 0]} rotation={[-Math.PI / 2, 0, 0]}>
        <ringGeometry args={[0.54, 0.605, 40]} />
        <meshBasicMaterial color="#83e6ff" />
      </mesh>
      <mesh position={[0, 1.405, 0]}>
        <cylinderGeometry args={[0.38, 0.38, 0.024, 32]} />
        <meshStandardMaterial color="#69c6ea" />
      </mesh>
    </>
  );
}
function Cache() {
  return (
    <group rotation={[0, -0.19, 0]}>
      {[0, 1, 2].map((i) => (
        <Case
          key={i}
          at={[0, 0.38 + i * 0.31, 0]}
          dimensions={[1.31, 0.23, 1.31]}
          r={0.075}
          color={["#b9323d", "#ea4243", "#ff5b47"][i]}
        />
      ))}
      <group rotation={[0, 0.69, 0]}>
        <Detail
          at={[0, 1.124, -0.35]}
          dimensions={[0.44, 0.01, 0.09]}
          color="#fff0dd"
        />
        <Detail
          at={[0, 1.126, -0.35]}
          dimensions={[0.095, 0.01, 0.38]}
          color="#fff0dd"
        />
        <mesh position={[-0.4, 1.127, 0.03]}>
          <cylinderGeometry args={[0.131, 0.131, 0.015, 18]} />
          <meshBasicMaterial color="#fff0dd" />
        </mesh>
        <Detail
          at={[0.39, 1.126, 0.03]}
          dimensions={[0.27, 0.012, 0.22]}
          color="#932631"
        />
        <Detail
          at={[0, 1.126, 0.37]}
          dimensions={[0.44, 0.01, 0.135]}
          color="#fff0dd"
        />
      </group>
    </group>
  );
}
function Gateway() {
  const shape = useMemo(() => {
    const s = new THREE.Shape();
    s.moveTo(0, 0.88);
    s.lineTo(0.74, 0.59);
    s.lineTo(0.7, -0.14);
    s.quadraticCurveTo(0.62, -0.59, 0, -0.91);
    s.quadraticCurveTo(-0.62, -0.59, -0.7, -0.14);
    s.lineTo(-0.74, 0.59);
    s.closePath();
    return s;
  }, []);
  return (
    <group position={[0, 1.16, 0]} rotation={[-0.28, 0.18, 0]}>
      <mesh position={[0, 0, -0.18]}>
        <extrudeGeometry
          args={[
            shape,
            {
              depth: 0.32,
              bevelSegments: 2,
              bevelThickness: 0.025,
              bevelSize: 0.04,
            },
          ]}
        />
        <meshStandardMaterial color="#7eb3ff" metalness={0.42} />
      </mesh>
      <mesh position={[0, 0, 0.18]} scale={0.86}>
        <shapeGeometry args={[shape]} />
        <meshStandardMaterial color="#276bea" roughness={0.5} />
      </mesh>
      <Line
        points={[
          [-0.34, 0.03, 0.23],
          [-0.1, -0.21, 0.23],
          [0.35, 0.29, 0.23],
        ]}
        color="#f4fbff"
        lineWidth={3.4}
      />
    </group>
  );
}
function Switch() {
  return (
    <group position={[0, 1.08, 0]} rotation={[-0.38, 0.14, 0]}>
      <mesh rotation={[Math.PI / 2, 0, 0]}>
        <cylinderGeometry args={[0.91, 0.91, 0.32, 6]} />
        <meshStandardMaterial color="#447fda" metalness={0.24} />
      </mesh>
      <mesh rotation={[Math.PI / 2, 0, 0]} position={[0, 0, 0.18]}>
        <cylinderGeometry args={[0.79, 0.79, 0.045, 6]} />
        <meshStandardMaterial color="#194da1" />
      </mesh>
      {[-0.38, 0, 0.38].map((y) => (
        <group key={y}>
          <Line
            points={[
              [-0.46, 0, 0.23],
              [-0.14, 0, 0.23],
              [0.11, y, 0.23],
              [0.45, y, 0.23],
            ]}
            color="#f0f8ff"
            lineWidth={2.1}
          />
          <Detail
            at={[0.43, y, 0.24]}
            dimensions={[0.15, 0.15, 0.04]}
            color="#f0f8ff"
          />
        </group>
      ))}
      <Detail
        at={[-0.41, 0, 0.23]}
        dimensions={[0.2, 0.2, 0.05]}
        color="#f0f8ff"
      />
    </group>
  );
}
function Clients() {
  return (
    <>
      {[
        [-0.48, 0.23],
        [0.5, 0.26],
        [0, -0.54],
      ].map(([x, z], i) => (
        <group
          key={x}
          position={[x, 0.35 + (i === 2 ? 0.3 : 0), z]}
          rotation={[0, i === 0 ? 0.25 : 0.05, 0]}
        >
          <Case
            at={[0, 0.32, 0]}
            dimensions={[0.91, 0.73, 0.14]}
            color={edge}
          />
          <Detail
            at={[0, 0.32, 0.074]}
            dimensions={[0.81, 0.61, 0.01]}
            color="#092342"
          />
          <Detail
            at={[-0.08, 0.465, 0.09]}
            dimensions={[0.48, 0.05, 0.01]}
            color="#68d4ff"
          />
          <Detail
            at={[-0.16, 0.33, 0.09]}
            dimensions={[0.32, 0.05, 0.01]}
            color="#509bff"
          />
          <Detail
            at={[-0.125, 0.195, 0.09]}
            dimensions={[0.39, 0.05, 0.01]}
            color="#76f5f5"
          />
          <Case
            at={[0, -0.07, 0.17]}
            dimensions={[0.87, 0.08, 0.54]}
            color={edge}
            r={0.025}
          />
        </group>
      ))}
    </>
  );
}
function Broker({ depth }: { depth: number }) {
  const height = 0.12 + Math.min(1, Math.log10(1 + depth) / 3) * 0.47;
  return (
    <>
      {[0, 1, 2, 3, 4].map((i) => (
        <group key={i} position={[(i - 2) * 0.31, 0.72 + height / 2, 0]}>
          <Case
            at={[0, 0, 0]}
            dimensions={[0.215, 0.82 + height, 1.04]}
            color={i % 2 ? "#7957cc" : "#aa86ff"}
          />
          <Detail
            at={[0, 0.21, 0.53]}
            dimensions={[0.093, 0.08, 0.018]}
            color="#f5eaff"
          />
          <Detail
            at={[0, -0.08, 0.535]}
            dimensions={[0.063, 0.26, 0.018]}
            color="#6948b0"
          />
        </group>
      ))}
    </>
  );
}
function Workers({ accent }: { accent: string }) {
  return (
    <>
      {[
        [-0.39, 0.29],
        [0.39, 0.27],
        [0, -0.42],
      ].map(([x, z], i) => (
        <group key={i} position={[x, 0.56 + (i === 2 ? 0.4 : 0), z]}>
          <Case
            at={[0, 0, 0]}
            dimensions={[0.69, 0.69, 0.7]}
            color={i === 2 ? "#a98ce4" : "#694fb3"}
            r={0.09}
          />
          <Detail
            at={[0, 0, 0.351]}
            dimensions={[0.46, 0.22, 0.04]}
            color="#251b54"
          />
          <Detail
            at={[0, 0, 0.375]}
            dimensions={[0.28, 0.072, 0.01]}
            color={accent}
          />
        </group>
      ))}
    </>
  );
}
export function Hardware({
  name,
  accent,
  active,
  down,
  depth,
}: {
  name: string;
  accent: string;
  active: boolean;
  down: boolean;
  depth: number;
}) {
  return (
    <group rotation={[0, -0.52, 0]}>
      <Case
        at={[0, 0, 0]}
        dimensions={[1.91, 0.16, 1.84]}
        color={active || down ? accent : "#28394f"}
        r={0.07}
      />
      <Case
        at={[0, 0.116, 0]}
        dimensions={[1.84, 0.15, 1.78]}
        color="#162031"
        r={0.069}
      />
      <Detail
        at={[0, 0.124, 0.9]}
        dimensions={[0.56, 0.044, 0.026]}
        color={accent}
      />
      {active && (
        <Line
          points={[
            [-1.1, 0, -1.07],
            [1.1, 0, -1.07],
            [1.1, 0, 1.07],
            [-1.1, 0, 1.07],
            [-1.1, 0, -1.07],
          ]}
          color={accent}
          lineWidth={1.6}
        />
      )}
      {name === "Clients" ? (
        <Clients />
      ) : name === "Gateway" ? (
        <Gateway />
      ) : name === "Balancer" ? (
        <Switch />
      ) : name === "Redis" ? (
        <Cache />
      ) : name === "PostgreSQL" ? (
        <Database accent={accent} />
      ) : name === "RabbitMQ" ? (
        <Broker depth={depth} />
      ) : name === "Workers" ? (
        <Workers accent={accent} />
      ) : (
        <Rack accent={accent} down={down} />
      )}
    </group>
  );
}
