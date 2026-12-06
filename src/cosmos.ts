import * as THREE from "three";
import { galaxyCenters } from "./layout";

export const clusterColors: Record<string, string> = {
  growth: "#82adf5",
  creation: "#b29be4",
  journey: "#e6bc86",
  connection: "#79c4d1",
};

export function createStarTexture() {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 128;
  const context = canvas.getContext("2d")!;
  const gradient = context.createRadialGradient(64, 64, 0, 64, 64, 64);
  gradient.addColorStop(0, "rgba(255,255,255,1)");
  gradient.addColorStop(0.045, "rgba(255,255,255,1)");
  gradient.addColorStop(0.12, "rgba(255,255,255,.6)");
  gradient.addColorStop(0.3, "rgba(255,255,255,.13)");
  gradient.addColorStop(0.65, "rgba(255,255,255,.025)");
  gradient.addColorStop(1, "rgba(255,255,255,0)");
  context.fillStyle = gradient;
  context.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(canvas);
}

/** Decorative stars never enter the memory graph or the picking index. */
export function createCosmos(light: boolean, quality: "high" | "low") {
  const group = new THREE.Group();
  let seed = 84219;
  const random = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  const materials: THREE.ShaderMaterial[] = [];
  const zones = new Map<THREE.ShaderMaterial, string[]>();
  const spinning: { points: THREE.Points; speed: number }[] = [];
  function pointsCloud(
    positions: number[],
    colors: number[],
    sizes: number[],
    opacity: number,
  ) {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute(
      "position",
      new THREE.Float32BufferAttribute(positions, 3),
    );
    geometry.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
    geometry.setAttribute("size", new THREE.Float32BufferAttribute(sizes, 1));
    const material = new THREE.ShaderMaterial({
      vertexColors: true,
      transparent: true,
      depthWrite: false,
      blending: light ? THREE.NormalBlending : THREE.AdditiveBlending,
      uniforms: {
        time: { value: 0 },
        opacity: { value: opacity },
        weight: { value: 1 },
      },
      vertexShader: `attribute float size; varying vec3 tint; varying float phase;
        void main(){ tint=color; phase=position.x*4.7+position.y*2.3; vec4 view=modelViewMatrix*vec4(position,1.); gl_Position=projectionMatrix*view; gl_PointSize=clamp(size*850./max(5.,-view.z),.7,7.); }`,
      fragmentShader: `uniform float time; uniform float opacity; uniform float weight; varying vec3 tint; varying float phase;
        void main(){ float r=length(gl_PointCoord-.5)*2.; if(r>1.)discard; float halo=exp(-r*r*5.)*(1.-smoothstep(.6,1.,r)); float pulse=.94+.06*sin(time*.6+phase); gl_FragColor=vec4(tint,halo*opacity*weight*pulse); }`,
    });
    const points = new THREE.Points(geometry, material);
    group.add(points);
    materials.push(material);
    return points;
  }

  const positions: number[] = [],
    colors: number[] = [],
    sizes: number[] = [];
  const count = quality === "high" ? 3600 : 1500;
  const tint = new THREE.Color();
  for (let index = 0; index < count; index++) {
    positions.push(
      (random() - 0.5) * 210,
      (random() - 0.5) * 140,
      -22 - random() * 95,
    );
    tint.set(light ? "#7991ab" : random() > 0.92 ? "#d8bba7" : "#b2c3e7");
    tint.multiplyScalar(0.45 + random() * 0.55).toArray(colors, index * 3);
    sizes.push(0.04 + random() ** 5 * 0.2);
  }
  pointsCloud(positions, colors, sizes, light ? 0.28 : 0.85);

  function galaxy(
    center: [number, number, number],
    color: string,
    radius: number,
    count: number,
    tilt: number,
    speed: number,
    themes: string[],
  ) {
    const positions: number[] = [],
      colors: number[] = [],
      sizes: number[] = [];
    const tint = new THREE.Color(color),
      white = new THREE.Color(light ? "#365471" : "#e7ebff");
    for (let index = 0; index < count; index++) {
      const r = random() ** 0.6 * radius;
      const arm = ((index % 3) * Math.PI * 2) / 3;
      const angle = arm + r * 0.62 + (random() - 0.5) * (0.8 + r * 0.04);
      const scatter = (random() - 0.5) * radius * 0.14;
      positions.push(
        Math.cos(angle) * r + scatter,
        (random() - 0.5) * (0.5 + r * 0.13),
        Math.sin(angle) * r + scatter,
      );
      tint
        .clone()
        .lerp(white, random() * 0.45)
        .multiplyScalar(light ? 0.65 : 0.55 + random() * 0.45)
        .toArray(colors, index * 3);
      sizes.push(0.05 + random() ** 3 * 0.23);
    }
    const points = pointsCloud(positions, colors, sizes, light ? 0.32 : 0.85);
    zones.set(points.material as THREE.ShaderMaterial, themes);
    points.position.set(...center);
    points.rotation.set(tilt, 0, 0.12);
    spinning.push({ points, speed });
    if (radius > 8) {
      const hazeMaterial = new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending: light ? THREE.NormalBlending : THREE.AdditiveBlending,
        uniforms: {
          tint: { value: new THREE.Color(color) },
          time: { value: 0 },
          opacity: { value: light ? 0.06 : 0.36 },
          weight: { value: 1 },
        },
        vertexShader: `varying vec2 p; void main(){p=uv*2.-1.;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
        fragmentShader: `varying vec2 p; uniform vec3 tint; uniform float opacity; uniform float time; uniform float weight;
          void main(){float r=length(p);float a=atan(p.y,p.x);float arm=pow(.5+.5*cos(a*3.-r*17.+time*.006),7.);float mist=(.4+.6*sin(p.x*39.+sin(p.y*23.)))*.3+.7;float glow=(arm*exp(-r*3.2)+exp(-r*10.)*.6)*mist*(1.-smoothstep(.65,1.,r));gl_FragColor=vec4(tint,glow*opacity*weight);}`,
      });
      const haze = new THREE.Mesh(
        new THREE.PlaneGeometry(radius * 2.3, radius * 2.3),
        hazeMaterial,
      );
      haze.position.set(...center);
      haze.rotation.set(tilt - Math.PI / 2, 0, 0.12);
      group.add(haze);
      materials.push(hazeMaterial);
      zones.set(hazeMaterial, themes);
    }
  }
  const density = quality === "high" ? 1 : 0.4;
  galaxy([-9, 0, 1], "#678ed3", 10.5, Math.floor(6200 * density), 0.44, 0.003, [
    "growth",
    "creation",
  ]);
  galaxy([9, 0, -1], "#c69d68", 10, Math.floor(6200 * density), -0.36, -0.002, [
    "journey",
    "connection",
  ]);
  Object.entries(galaxyCenters).forEach(([id, center], index) => {
    galaxy(
      center,
      clusterColors[id],
      4.7,
      Math.floor(1300 * density),
      0.55 + index * 0.15,
      0.002,
      [id],
    );
  });

  const nebulaMaterial = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: { time: { value: 0 }, opacity: { value: light ? 0.06 : 0.48 } },
    vertexShader: `varying vec2 uvPosition; void main(){uvPosition=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
    fragmentShader: `varying vec2 uvPosition; uniform float time; uniform float opacity;
      float hash(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
      float noise(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),mix(hash(i+vec2(0,1)),hash(i+vec2(1,1)),f.x),f.y);}
      float fbm(vec2 p){float a=.5,v=0.;for(int i=0;i<4;i++){v+=a*noise(p);p=p*2.03+4.7;a*=.5;}return v;}
      void main(){vec2 p=uvPosition*vec2(9.,6.);float cloud=fbm(p+time*.002);float band=exp(-pow((uvPosition.y-.25-uvPosition.x*.48)*4.,2.));float dust=smoothstep(.32,.79,cloud)*band;vec3 color=mix(vec3(.08,.18,.34),vec3(.25,.15,.36),fbm(p*.5+11.));gl_FragColor=vec4(color,dust*opacity);}`,
  });
  const nebula = new THREE.Mesh(
    new THREE.PlaneGeometry(180, 115),
    nebulaMaterial,
  );
  nebula.position.set(0, 8, -48);
  group.add(nebula);
  return {
    group,
    update(time: number, weight: number, selectedCluster?: string) {
      materials.forEach((material) => {
        material.uniforms.time.value = time;
        const theme = zones.get(material);
        material.uniforms.weight.value =
          selectedCluster && theme
            ? theme.includes(selectedCluster)
              ? 0.85
              : 0.18
            : weight;
      });
      spinning.forEach(({ points, speed }) => {
        points.rotation.y = time * speed;
      });
      nebulaMaterial.uniforms.time.value = time;
    },
  };
}
