import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import {
  clusters,
  type GraphNode,
  type GraphEdge,
  type RelationType,
} from "./data";
import {
  galaxyCenters,
  getActiveSecondaryClusters,
  type LayoutNode,
} from "./layout";
import { createCosmos, createStarTexture, clusterColors } from "./cosmos";

export const colors: Record<string, string> = {
  person: "#91c9ff",
  event: "#e7ba76",
  idea: "#b4a0f4",
  bridge: "#7cdbcc",
  evidence: "#9baec3",
  special: "#e59c98",
};
export const relationColors: Record<RelationType, string> = {
  confirmed: "#96b9de",
  shared: "#cfb385",
  growth: "#a69adb",
  temporal: "#6b93ac",
  semantic: "#637787",
  conflict: "#dc8e8c",
  inferred: "#ba9c72",
};
const typeNames = {
  person: "人物",
  event: "事件",
  idea: "观点",
  bridge: "关系桥接",
  evidence: "证据",
  special: "特殊状态",
};
export interface SceneFocus {
  position: [number, number, number];
  overview?: boolean;
  deep?: boolean;
  cluster?: string;
  key: number;
}
interface Props {
  nodes: GraphNode[];
  edges: GraphEdge[];
  layout: Map<string, LayoutNode>;
  visible: GraphNode[];
  visibleEdges: GraphEdge[];
  selected: string | null;
  highlighted: Set<string>;
  focus: SceneFocus;
  theme: string;
  quality: "high" | "low";
  onSelect: (id: string, deep?: boolean) => void;
  onClear: () => void;
  onCluster: (id: string) => void;
}

export function Scene(props: Props) {
  const host = useRef<HTMLDivElement>(null);
  const state = useRef(props);
  state.current = props;
  const [error, setError] = useState(false);
  const [hovered, setHovered] = useState<GraphNode | null>(null);
  const hoverId = useRef<string | null>(null);
  const fly = useRef<((focus: SceneFocus) => void) | null>(null);
  const lastFocus = useRef(-1);
  const savedView = useRef<{
    position: THREE.Vector3;
    target: THREE.Vector3;
    focusKey: number;
  } | null>(null);

  useEffect(() => {
    const nodes = props.nodes;
    const edges = props.edges;
    const galaxyLayout = props.layout;
    const container = host.current!;
    const light = props.theme === "paper";
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(light ? "#e6ebf1" : "#030713");
    const camera = new THREE.PerspectiveCamera(48, 1, 0.1, 350);
    camera.position.set(0, 6, 43);
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: true,
        powerPreference: "high-performance",
      });
    } catch {
      setError(true);
      return;
    }
    setError(false);
    renderer.setPixelRatio(
      Math.min(devicePixelRatio, props.quality === "high" ? 1.75 : 1),
    );
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    container.prepend(renderer.domElement);
    const controls = new OrbitControls(camera, renderer.domElement);
    if (savedView.current) {
      camera.position.copy(savedView.current.position);
      controls.target.copy(savedView.current.target);
    }
    controls.enableDamping = true;
    controls.dampingFactor = 0.065;
    controls.minDistance = 8;
    controls.maxDistance = 82;
    controls.minPolarAngle = 0.35;
    controls.maxPolarAngle = Math.PI - 0.45;
    const destination = camera.position.clone();
    const target = new THREE.Vector3();
    const boundsMin = new THREE.Vector3(-26, -17, -15),
      boundsMax = new THREE.Vector3(26, 17, 15);
    let flying = false;
    fly.current = (focus) => {
      target.set(...focus.position);
      const related = state.current.visibleEdges.filter(
        (edge) =>
          edge.source === state.current.selected ||
          edge.target === state.current.selected,
      );
      const radius = related.reduce((maximum, edge) => {
        const other =
          edge.source === state.current.selected ? edge.target : edge.source;
        return Math.max(
          maximum,
          target.distanceTo(
            new THREE.Vector3(...galaxyLayout.get(other)!.position),
          ),
        );
      }, 0);
      const distance = focus.overview
        ? 43
        : focus.deep
          ? 17
          : focus.cluster
            ? 25
            : Math.min(48, Math.max(28, radius * 1.65));
      const direction = focus.overview
        ? new THREE.Vector3(0, 0.13, 1).normalize()
        : camera.position.clone().sub(controls.target).normalize();
      destination.copy(target).addScaledVector(direction, distance);
      flying = true;
    };
    controls.addEventListener("start", () => {
      flying = false;
    });
    if (
      !savedView.current ||
      savedView.current.focusKey !== state.current.focus.key
    )
      fly.current(state.current.focus);
    lastFocus.current = state.current.focus.key;
    const cosmos = createCosmos(light, props.quality);
    scene.add(cosmos.group);
    const starTexture = createStarTexture();
    const nodeIndex = new Map(nodes.map((node, index) => [node.id, index]));
    const positions = new Float32Array(nodes.length * 3),
      starColors = new Float32Array(nodes.length * 3);
    const sizes = new Float32Array(nodes.length),
      strengths = new Float32Array(nodes.length);
    const dummy = new THREE.Object3D();
    const spheres = new THREE.InstancedMesh(
      new THREE.SphereGeometry(1, 16, 12),
      new THREE.MeshBasicMaterial({ color: "#ffffff" }),
      nodes.length,
    );
    spheres.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    spheres.frustumCulled = false;
    scene.add(spheres);
    const starGeometry = new THREE.BufferGeometry();
    nodes.forEach((node, index) => {
      positions.set(galaxyLayout.get(node.id)!.position, index * 3);
      new THREE.Color(
        node.id === "shared-core"
          ? "#f2c68c"
          : node.id === "self-core"
            ? "#9bc5ff"
            : clusterColors[node.cluster],
      ).toArray(starColors, index * 3);
    });
    starGeometry.setAttribute(
      "position",
      new THREE.BufferAttribute(positions, 3),
    );
    starGeometry.setAttribute(
      "color",
      new THREE.BufferAttribute(starColors, 3),
    );
    starGeometry.setAttribute(
      "size",
      new THREE.BufferAttribute(sizes, 1).setUsage(THREE.DynamicDrawUsage),
    );
    starGeometry.setAttribute(
      "strength",
      new THREE.BufferAttribute(strengths, 1).setUsage(THREE.DynamicDrawUsage),
    );
    const starMaterial = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      vertexColors: true,
      blending: light ? THREE.NormalBlending : THREE.AdditiveBlending,
      uniforms: {
        pixelRatio: { value: renderer.getPixelRatio() },
        map: { value: starTexture },
      },
      vertexShader: `attribute float size; attribute float strength; varying vec3 tint; varying float alpha; uniform float pixelRatio;
        void main(){ tint=color; alpha=strength; vec4 view=modelViewMatrix*vec4(position,1.); gl_Position=projectionMatrix*view; gl_PointSize=clamp(size*pixelRatio*650./max(3.,-view.z),1.,240.); }`,
      fragmentShader: `uniform sampler2D map; varying vec3 tint; varying float alpha;
        void main(){ vec4 glow=texture2D(map,gl_PointCoord); gl_FragColor=vec4(tint,glow.a*alpha); }`,
    });
    const starPoints = new THREE.Points(starGeometry, starMaterial);
    starPoints.frustumCulled = false;
    scene.add(starPoints);
    const statusObjects = nodes
      .filter((node) => node.type !== "evidence")
      .map((node) => {
        const layout = galaxyLayout.get(node.id)!;
        const group = new THREE.Group();
        group.position.set(...layout.position);
        {
          const points = new THREE.EllipseCurve(
            0,
            0,
            0.34,
            0.34,
            0,
            Math.PI * 2,
            false,
            0,
          )
            .getPoints(48)
            .map((point) => new THREE.Vector3(point.x, point.y, 0));
          const material = new THREE.LineDashedMaterial({
            color: node.status === "conflict" ? "#eaa1a9" : "#a9b9d6",
            transparent: true,
            opacity: 0.7,
            dashSize: node.status === "inferred" ? 0.06 : 1,
            gapSize: node.status === "inferred" ? 0.07 : 0,
          });
          const ring = new THREE.LineLoop(
            new THREE.BufferGeometry().setFromPoints(points),
            material,
          );
          ring.computeLineDistances();
          ring.userData.statusRing = true;
          group.add(ring);
        }
        layout.secondaryClusters.slice(0, 2).forEach((cluster, index) => {
          const marker = new THREE.Mesh(
            new THREE.SphereGeometry(0.045, 8, 6),
            new THREE.MeshBasicMaterial({ color: clusterColors[cluster] }),
          );
          marker.position.set(0.39 + index * 0.12, 0.17, 0);
          group.add(marker);
          marker.userData.secondaryCluster = cluster;
        });
        scene.add(group);
        return { node, group };
      });
    const byId = new Map(nodes.map((node) => [node.id, node]));
    const edgeObjects = edges.map((edge) => {
      const start = new THREE.Vector3(
          ...galaxyLayout.get(edge.source)!.position,
        ),
        end = new THREE.Vector3(...galaxyLayout.get(edge.target)!.position);
      const midpoint = start.clone().lerp(end, 0.5);
      midpoint.z += Math.min(start.distanceTo(end) * 0.15, 3.5);
      const geometry = new THREE.BufferGeometry().setFromPoints(
        new THREE.QuadraticBezierCurve3(start, midpoint, end).getPoints(48),
      );
      const uncertain =
        !edge.evidenceIds.length ||
        ["semantic", "inferred", "conflict", "temporal"].includes(edge.type);
      const material = new THREE.LineDashedMaterial({
        color: relationColors[edge.type],
        transparent: true,
        opacity: 0,
        dashSize: uncertain
          ? edge.type === "semantic"
            ? 0.045
            : 0.16
          : 100000,
        gapSize: uncertain ? 0.16 : 0,
        depthWrite: false,
      });
      const line = new THREE.Line(geometry, material);
      line.computeLineDistances();
      scene.add(line);
      return { edge, line, progress: 0, active: false };
    });
    const labels = nodes
      .filter((node) => node.id.endsWith("-core"))
      .map((node) => {
        const element = document.createElement("button");
        element.className = "map-label core-label";
        element.textContent = node.id === "self-core" ? "自身成长" : "共同经历";
        element.onclick = () => state.current.onSelect(node.id);
        container.appendChild(element);
        return { node, element };
      });
    const selectedLabel = document.createElement("button");
    selectedLabel.className = "map-label selected-memory-label";
    selectedLabel.onclick = () => {
      if (state.current.selected)
        state.current.onSelect(state.current.selected, true);
    };
    container.appendChild(selectedLabel);
    const clusterLabels = clusters.map((cluster) => {
      const element = document.createElement("button");
      element.className = "cluster-label";
      element.textContent = cluster.name;
      element.style.setProperty("--cluster-color", clusterColors[cluster.id]);
      element.onclick = () => state.current.onCluster(cluster.id);
      container.appendChild(element);
      return { cluster, element };
    });
    const pointer = new THREE.Vector2();
    let visibleIdSet = new Set(state.current.visible.map((node) => node.id));
    const edgeKey = (edge: GraphEdge) => `${edge.source}|${edge.target}`;
    let visibleEdgeMap = new Map(
        state.current.visibleEdges.map((edge) => [edgeKey(edge), edge]),
      ),
      adjacent = new Set<string>();
    let visibleById = new Map(
      state.current.visible.map((node) => [node.id, node]),
    );
    let activeSecondary = new Map<string, string[]>();
    let lastProps: Props | null = null;
    const getHit = (event: PointerEvent | MouseEvent) => {
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.set(
        ((event.clientX - rect.left) / rect.width) * 2 - 1,
        (-(event.clientY - rect.top) / rect.height) * 2 + 1,
      );
      let nearest: string | null = null,
        distance = Infinity;
      for (const node of state.current.visible) {
        const position = new THREE.Vector3(
            ...galaxyLayout.get(node.id)!.position,
          ),
          projected = position.clone().project(camera);
        const pixels = Math.hypot(
          ((projected.x - pointer.x) * rect.width) / 2,
          ((projected.y - pointer.y) * rect.height) / 2,
        );
        const depth = camera.position.distanceTo(position);
        if (
          projected.z < 1 &&
          pixels < (node.id.endsWith("-core") ? 22 : 12) &&
          depth < distance
        ) {
          nearest = node.id;
          distance = depth;
        }
      }
      return nearest;
    };
    const move = (event: PointerEvent) => {
      const id = getHit(event);
      if (id !== hoverId.current) {
        hoverId.current = id;
        setHovered(id ? byId.get(id)! : null);
      }
      renderer.domElement.style.cursor = id ? "pointer" : "grab";
    };
    let down = { x: 0, y: 0 };
    let clickTimer: ReturnType<typeof setTimeout> | undefined;
    const pointerDown = (event: PointerEvent) => {
      down = { x: event.clientX, y: event.clientY };
    };
    const click = (event: PointerEvent) => {
      if (
        event.button !== 0 ||
        Math.hypot(event.clientX - down.x, event.clientY - down.y) > 5
      )
        return;
      const id = getHit(event);
      clearTimeout(clickTimer);
      clickTimer = setTimeout(() => {
        if (id) state.current.onSelect(id);
        else state.current.onClear();
      }, 200);
    };
    const doubleClick = (event: MouseEvent) => {
      clearTimeout(clickTimer);
      const id = getHit(event);
      if (id) state.current.onSelect(id, true);
    };
    const leave = () => {
      hoverId.current = null;
      setHovered(null);
    };
    renderer.domElement.addEventListener("pointermove", move);
    renderer.domElement.addEventListener("pointerleave", leave);
    renderer.domElement.addEventListener("pointerdown", pointerDown);
    renderer.domElement.addEventListener("pointerup", click);
    renderer.domElement.addEventListener("dblclick", doubleClick);
    let width = 1,
      height = 1;
    const resize = new ResizeObserver(() => {
      width = container.clientWidth;
      height = container.clientHeight;
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      renderer.setSize(width, height);
    });
    resize.observe(container);
    const vector = new THREE.Vector3(),
      color = new THREE.Color(),
      white = new THREE.Color("#ffffff");
    const reveal = new Float32Array(nodes.length),
      weights = new Float32Array(nodes.length).fill(1);
    let frame = 0,
      previousTime = performance.now(),
      labelTime = 0,
      sampleTime = previousTime,
      frames = 0,
      frameTotal = 0;
    const metrics: number[] = [];
    function projectLabel(
      element: HTMLElement,
      position: [number, number, number],
      offset: number,
      show: boolean,
    ) {
      vector.set(...position).project(camera);
      const x = ((vector.x + 1) * width) / 2,
        y = ((1 - vector.y) * height) / 2 + offset;
      element.style.display =
        show &&
        vector.z < 1 &&
        x > 15 &&
        x < width - 15 &&
        y > 82 &&
        y < height - 65
          ? ""
          : "none";
      element.style.transform = `translate(-50%,0) translate(${x.toFixed(1)}px,${y.toFixed(1)}px)`;
    }
    function animate(now: number) {
      frame = requestAnimationFrame(animate);
      const elapsed = (now - previousTime) / 1000,
        dt = Math.min(elapsed, 0.05);
      previousTime = now;
      const blend = 1 - Math.exp(-dt * 5),
        current = state.current;
      if (lastProps !== current) {
        visibleIdSet = new Set(current.visible.map((node) => node.id));
        visibleEdgeMap = new Map(
          current.visibleEdges.map((edge) => [edgeKey(edge), edge]),
        );
        visibleById = new Map(current.visible.map((node) => [node.id, node]));
        adjacent = new Set(
          current.visibleEdges
            .filter(
              (edge) =>
                edge.source === current.selected ||
                edge.target === current.selected,
            )
            .flatMap((edge) => [edge.source, edge.target]),
        );
        activeSecondary = new Map(
          current.visible.map((node) => [
            node.id,
            getActiveSecondaryClusters(
              node,
              current.visible,
              current.visibleEdges,
            ),
          ]),
        );
        lastProps = current;
      }
      if (flying) {
        camera.position.lerp(destination, blend);
        controls.target.lerp(target, blend);
        if (
          camera.position.distanceTo(destination) < 0.015 &&
          controls.target.distanceTo(target) < 0.015
        )
          flying = false;
      }
      controls.target.clamp(boundsMin, boundsMax);
      controls.update();
      const selectedNode = current.selected
        ? byId.get(current.selected)
        : undefined;
      cosmos.update(
        now / 1000,
        current.selected ? 0.62 : 1,
        selectedNode?.cluster,
      );
      nodes.forEach((node, index) => {
        const layout = galaxyLayout.get(node.id)!,
          active = visibleIdSet.has(node.id);
        reveal[index] = active ? Math.min(1, reveal[index] + dt * 2.5) : 0;
        const direct =
            adjacent.has(node.id) || current.highlighted.has(node.id),
          sameCluster = selectedNode?.cluster === node.cluster;
        const desiredWeight = current.selected
          ? node.id === current.selected
            ? 1.25
            : direct
              ? 1
              : sameCluster
                ? 0.44
                : 0.12
          : current.highlighted.size
            ? current.highlighted.has(node.id)
              ? 1.1
              : 0.23
            : 0.9;
        weights[index] = THREE.MathUtils.lerp(
          weights[index],
          desiredWeight,
          blend,
        );
        const radius = node.id.endsWith("-core")
          ? 0.34
          : 0.075 + layout.importance * 0.12;
        dummy.position.set(...layout.position);
        dummy.scale.setScalar(
          radius * reveal[index] * (node.id === current.selected ? 1.4 : 1),
        );
        dummy.updateMatrix();
        spheres.setMatrixAt(index, dummy.matrix);
        color
          .fromArray(starColors, index * 3)
          .lerp(white, light ? 0 : 0.3)
          .multiplyScalar(weights[index]);
        spheres.setColorAt(index, color);
        sizes[index] =
          (node.id.endsWith("-core") ? 4.8 : 1.6 + layout.importance * 1.5) *
          reveal[index] *
          (node.id === current.selected || node.id === hoverId.current
            ? 1.35
            : 1);
        strengths[index] =
          weights[index] *
          reveal[index] *
          (visibleById.get(node.id)?.status === "sleeping" ? 0.35 : 0.85) *
          (light ? 0.5 : 1);
      });
      spheres.instanceMatrix.needsUpdate = true;
      if (spheres.instanceColor) spheres.instanceColor.needsUpdate = true;
      starGeometry.attributes.size.needsUpdate = true;
      starGeometry.attributes.strength.needsUpdate = true;
      statusObjects.forEach(({ node, group }) => {
        const index = nodeIndex.get(node.id)!;
        group.visible = visibleIdSet.has(node.id) && weights[index] > 0.2;
        group.scale.setScalar(reveal[index]);
        group.quaternion.copy(camera.quaternion);
        group.children.forEach((child) => {
          if (child.userData.statusRing) {
            const status = visibleById.get(node.id)?.status;
            child.visible = !!status && status !== "confirmed";
            const ring = child as THREE.Line<
              THREE.BufferGeometry,
              THREE.LineDashedMaterial
            >;
            ring.material.color.set(
              status === "conflict" ? "#eaa1a9" : "#a9b9d6",
            );
            ring.material.dashSize = status === "inferred" ? 0.06 : 1;
            ring.material.gapSize = status === "inferred" ? 0.07 : 0;
          }
          if (child.userData.secondaryCluster)
            child.visible =
              activeSecondary
                .get(node.id)
                ?.includes(child.userData.secondaryCluster) ?? false;
        });
      });
      edgeObjects.forEach((object) => {
        const { line } = object;
        const activeEdge = visibleEdgeMap.get(edgeKey(object.edge));
        const edge = activeEdge || object.edge;
        const active = !!activeEdge;
        if (!active) {
          line.visible = false;
          object.progress = 0;
          object.active = false;
          return;
        }
        if (!object.active) {
          object.progress = 0;
          object.active = true;
        }
        const uncertain =
          !edge.evidenceIds.length ||
          ["semantic", "inferred", "conflict", "temporal"].includes(edge.type);
        line.material.color.set(relationColors[edge.type]);
        line.material.dashSize = uncertain
          ? edge.type === "semantic"
            ? 0.045
            : 0.16
          : 100000;
        line.material.gapSize = uncertain ? 0.16 : 0;
        object.progress = Math.min(1, object.progress + dt * 1.8);
        line.geometry.setDrawRange(0, Math.floor(49 * object.progress));
        const direct =
          edge.source === current.selected || edge.target === current.selected;
        const searchMatch =
          current.highlighted.has(edge.source) &&
          current.highlighted.has(edge.target);
        const base = current.selected
          ? direct
            ? 0.65
            : searchMatch
              ? 0.23
              : 0.025
          : current.highlighted.size
            ? searchMatch
              ? 0.48
              : 0.025
            : edge.source.endsWith("-core") || edge.target.endsWith("-core")
              ? 0.17
              : 0.07;
        line.material.opacity = THREE.MathUtils.lerp(
          line.material.opacity,
          base * (light ? 0.9 : 1),
          blend,
        );
        line.visible = line.material.opacity > 0.015;
      });
      if (now - labelTime > 80) {
        labelTime = now;
        labels.forEach(({ node, element }) =>
          projectLabel(
            element,
            galaxyLayout.get(node.id)!.position,
            32,
            visibleIdSet.has(node.id) && !current.selected,
          ),
        );
        if (selectedNode && visibleIdSet.has(selectedNode.id)) {
          selectedLabel.textContent = selectedNode.title;
          projectLabel(
            selectedLabel,
            galaxyLayout.get(selectedNode.id)!.position,
            26,
            true,
          );
        } else selectedLabel.style.display = "none";
        clusterLabels.forEach(({ cluster, element }) => {
          const center = [...galaxyCenters[cluster.id]] as [
            number,
            number,
            number,
          ];
          center[1] += center[1] > 0 ? 3.4 : -3.6;
          projectLabel(
            element,
            center,
            0,
            !current.selected || selectedNode?.cluster === cluster.id,
          );
          element.classList.toggle(
            "active",
            current.focus.cluster === cluster.id,
          );
        });
      }
      renderer.render(scene, camera);
      frames++;
      frameTotal += elapsed * 1000;
      if (now - sampleTime >= 1000) {
        const fps = (frames * 1000) / (now - sampleTime);
        metrics.push(fps);
        if (metrics.length > 30) metrics.shift();
        container.dataset.fps = fps.toFixed(1);
        container.dataset.frameMs = (frameTotal / frames).toFixed(2);
        container.dataset.drawCalls = String(renderer.info.render.calls);
        container.dataset.points = String(renderer.info.render.points);
        container.dataset.triangles = String(renderer.info.render.triangles);
        container.dataset.geometries = String(renderer.info.memory.geometries);
        container.dataset.textures = String(renderer.info.memory.textures);
        container.dataset.quality = current.quality;
        container.dataset.fpsSamples = metrics
          .map((value) => value.toFixed(1))
          .join(",");
        frames = 0;
        frameTotal = 0;
        sampleTime = now;
      }
    }
    frame = requestAnimationFrame(animate);
    return () => {
      savedView.current = {
        position: camera.position.clone(),
        target: controls.target.clone(),
        focusKey: lastFocus.current,
      };
      cancelAnimationFrame(frame);
      clearTimeout(clickTimer);
      resize.disconnect();
      controls.dispose();
      labels.forEach((label) => label.element.remove());
      clusterLabels.forEach((label) => label.element.remove());
      selectedLabel.remove();
      const geometries = new Set<THREE.BufferGeometry>(),
        materials = new Set<THREE.Material>();
      scene.traverse((object) => {
        const mesh = object as THREE.Mesh;
        if (mesh.geometry) geometries.add(mesh.geometry);
        if (mesh.material)
          (Array.isArray(mesh.material)
            ? mesh.material
            : [mesh.material]
          ).forEach((material) => materials.add(material));
      });
      geometries.forEach((geometry) => geometry.dispose());
      materials.forEach((material) => material.dispose());
      starTexture.dispose();
      renderer.dispose();
      renderer.domElement.remove();
      fly.current = null;
    };
  }, [props.theme, props.quality, props.nodes, props.edges, props.layout]);
  useEffect(() => {
    if (lastFocus.current !== props.focus.key) {
      fly.current?.(props.focus);
      lastFocus.current = props.focus.key;
    }
  }, [
    props.focus,
    props.theme,
    props.quality,
    props.nodes,
    props.edges,
    props.layout,
  ]);
  return (
    <div ref={host} className="scene" aria-label="可交互三维记忆星图">
      {error && (
        <div className="scene-error">
          WebGL
          初始化失败，请使用启用硬件加速的现代桌面浏览器。仍可通过左侧目录探索记忆。
        </div>
      )}
      {hovered && (
        <div className="hover-card">
          <i style={{ background: clusterColors[hovered.cluster] }} />
          <strong>{hovered.title}</strong>
          <small>
            {typeNames[hovered.type]} ·{" "}
            {clusters.find((cluster) => cluster.id === hovered.cluster)?.name}
          </small>
        </div>
      )}
    </div>
  );
}
