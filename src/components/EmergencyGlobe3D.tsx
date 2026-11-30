'use client';

import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import RadarHero3D from '@/components/RadarHero3D';

const RESPONDER_LOCATIONS = [
  { latitude: 28, longitude: -52, color: 0x34d399 },
  { latitude: 48, longitude: 38, color: 0x22d3ee },
  { latitude: -18, longitude: 72, color: 0x34d399 },
  { latitude: -42, longitude: -35, color: 0x22d3ee },
];

function pointOnGlobe(latitude: number, longitude: number, radius: number): THREE.Vector3 {
  const phi = ((90 - latitude) * Math.PI) / 180;
  const theta = ((longitude + 180) * Math.PI) / 180;
  return new THREE.Vector3(
    -radius * Math.sin(phi) * Math.cos(theta),
    radius * Math.cos(phi),
    radius * Math.sin(phi) * Math.sin(theta)
  );
}

export default function EmergencyGlobe3D() {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [webglAvailable, setWebglAvailable] = useState<boolean | null>(null);

  useEffect(() => {
    const container = containerRef.current;
    const canvas = canvasRef.current;
    if (!container || !canvas) return;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        canvas,
        alpha: true,
        antialias: false,
        powerPreference: 'low-power',
      });
    } catch {
      const fallbackTimer = window.setTimeout(() => setWebglAvailable(false), 0);
      return () => window.clearTimeout(fallbackTimer);
    }

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(34, 1, 0.1, 20);
    camera.position.set(0, 0, 3.5);

    const globe = new THREE.Group();
    globe.rotation.x = -0.12;
    scene.add(globe);

    const fillGeometry = new THREE.SphereGeometry(1, 28, 20);
    const fillMaterial = new THREE.MeshBasicMaterial({
      color: 0x071421,
      transparent: true,
      opacity: 0.8,
    });
    globe.add(new THREE.Mesh(fillGeometry, fillMaterial));

    const wireGeometry = new THREE.SphereGeometry(1.006, 28, 20);
    const wireMaterial = new THREE.MeshBasicMaterial({
      color: 0x22d3ee,
      wireframe: true,
      transparent: true,
      opacity: 0.42,
    });
    globe.add(new THREE.Mesh(wireGeometry, wireMaterial));

    const equatorGeometry = new THREE.TorusGeometry(1.035, 0.003, 4, 80);
    const equatorMaterial = new THREE.MeshBasicMaterial({
      color: 0x10b981,
      transparent: true,
      opacity: 0.38,
    });
    const equator = new THREE.Mesh(equatorGeometry, equatorMaterial);
    equator.rotation.x = Math.PI / 2;
    globe.add(equator);

    const network = new THREE.Group();
    globe.add(network);

    const nodeGeometry = new THREE.SphereGeometry(0.035, 8, 6);
    const haloGeometry = new THREE.SphereGeometry(0.075, 8, 6);
    const nodeMaterials = new Map<number, THREE.MeshBasicMaterial>();
    const haloMaterials = new Map<number, THREE.MeshBasicMaterial>();
    const nodePoints = RESPONDER_LOCATIONS.map(({ latitude, longitude, color }) => {
      const position = pointOnGlobe(latitude, longitude, 1.025);
      let nodeMaterial = nodeMaterials.get(color);
      if (!nodeMaterial) {
        nodeMaterial = new THREE.MeshBasicMaterial({ color, toneMapped: false });
        nodeMaterials.set(color, nodeMaterial);
      }
      let haloMaterial = haloMaterials.get(color);
      if (!haloMaterial) {
        haloMaterial = new THREE.MeshBasicMaterial({
          color,
          transparent: true,
          opacity: 0.16,
          depthWrite: false,
          toneMapped: false,
        });
        haloMaterials.set(color, haloMaterial);
      }

      const halo = new THREE.Mesh(haloGeometry, haloMaterial);
      halo.position.copy(position);
      network.add(halo);

      const node = new THREE.Mesh(nodeGeometry, nodeMaterial);
      node.position.copy(position);
      network.add(node);
      return position;
    });

    for (let index = 0; index < nodePoints.length; index += 1) {
      const start = nodePoints[index];
      const end = nodePoints[(index + 1) % nodePoints.length];
      const arcPoints = Array.from({ length: 25 }, (_, pointIndex) => {
        const progress = pointIndex / 24;
        return start
          .clone()
          .lerp(end, progress)
          .normalize()
          .multiplyScalar(1.025 + Math.sin(progress * Math.PI) * 0.12);
      });
      const curve = new THREE.CatmullRomCurve3(arcPoints);
      const arcGeometry = new THREE.TubeGeometry(curve, 24, 0.004, 4, false);
      const arcMaterial = new THREE.MeshBasicMaterial({
        color: 0x22d3ee,
        transparent: true,
        opacity: 0.56,
        toneMapped: false,
      });
      network.add(new THREE.Mesh(arcGeometry, arcMaterial));
    }

    const beaconPosition = pointOnGlobe(12, 12, 1.045);
    const beacon = new THREE.Group();
    beacon.position.copy(beaconPosition);
    beacon.quaternion.setFromUnitVectors(
      new THREE.Vector3(0, 0, 1),
      beaconPosition.clone().normalize()
    );
    globe.add(beacon);

    const beaconGeometry = new THREE.SphereGeometry(0.038, 10, 8);
    const beaconMaterial = new THREE.MeshBasicMaterial({
      color: 0xef4444,
      toneMapped: false,
    });
    beacon.add(new THREE.Mesh(beaconGeometry, beaconMaterial));

    const pulseGeometry = new THREE.TorusGeometry(0.075, 0.006, 4, 24);
    const pulseMaterial = new THREE.MeshBasicMaterial({
      color: 0xef4444,
      transparent: true,
      opacity: 0.8,
      toneMapped: false,
    });
    const pulse = new THREE.Mesh(pulseGeometry, pulseMaterial);
    beacon.add(pulse);

    const rescueGeometry = new THREE.TorusGeometry(0.052, 0.004, 4, 20);
    const rescueMaterial = new THREE.MeshBasicMaterial({
      color: 0x34d399,
      transparent: true,
      opacity: 0.65,
      toneMapped: false,
    });
    const rescueRing = new THREE.Mesh(rescueGeometry, rescueMaterial);
    rescueRing.position.z = 0.012;
    beacon.add(rescueRing);

    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));

    const resize = () => {
      const { width, height } = container.getBoundingClientRect();
      const safeWidth = Math.max(1, width);
      const safeHeight = Math.max(1, height);
      camera.aspect = safeWidth / safeHeight;
      camera.updateProjectionMatrix();
      renderer.setSize(safeWidth, safeHeight, false);
    };

    resize();
    const resizeObserver = new ResizeObserver(resize);
    resizeObserver.observe(container);

    let dragging = false;
    let activePointer: number | null = null;
    let previousX = 0;
    let previousY = 0;
    const onPointerDown = (event: PointerEvent) => {
      dragging = true;
      activePointer = event.pointerId;
      previousX = event.clientX;
      previousY = event.clientY;
      canvas.setPointerCapture(event.pointerId);
    };
    const onPointerMove = (event: PointerEvent) => {
      if (!dragging || activePointer !== event.pointerId) return;
      globe.rotation.y += (event.clientX - previousX) * 0.008;
      globe.rotation.x = THREE.MathUtils.clamp(
        globe.rotation.x + (event.clientY - previousY) * 0.006,
        -1.05,
        1.05
      );
      previousX = event.clientX;
      previousY = event.clientY;
    };
    const stopDragging = (event: PointerEvent) => {
      if (activePointer !== event.pointerId) return;
      dragging = false;
      activePointer = null;
    };
    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('pointermove', onPointerMove);
    canvas.addEventListener('pointerup', stopDragging);
    canvas.addEventListener('pointercancel', stopDragging);
    canvas.addEventListener('lostpointercapture', stopDragging);

    let frameId = 0;
    let previousFrameTime = 0;
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const renderFrame = (time: number) => {
      const delta = previousFrameTime ? Math.min((time - previousFrameTime) / 1000, 0.05) : 0;
      previousFrameTime = time;
      if (!dragging && !reducedMotion) {
        globe.rotation.y += delta * 0.12;
        network.rotation.y += delta * 0.08;
      }

      if (!reducedMotion) {
        const pulsePhase = (Math.sin(time * 0.003) + 1) / 2;
        const pulseScale = 0.85 + pulsePhase * 0.8;
        pulse.scale.setScalar(pulseScale);
        pulseMaterial.opacity = 0.25 + (1 - pulsePhase) * 0.65;
        pulseMaterial.color.setRGB(0.94, 0.08 + pulsePhase * 0.72, 0.27, THREE.SRGBColorSpace);
      }

      renderer.render(scene, camera);
      frameId = window.requestAnimationFrame(renderFrame);
    };
    frameId = window.requestAnimationFrame(renderFrame);

    let resourcesDisposed = false;
    const disposeResources = () => {
      if (resourcesDisposed) return;
      resourcesDisposed = true;
      const geometries = new Set<THREE.BufferGeometry>();
      const materials = new Set<THREE.Material>();
      scene.traverse((object) => {
        if (object instanceof THREE.Mesh) {
          geometries.add(object.geometry);
          const meshMaterials = Array.isArray(object.material)
            ? object.material
            : [object.material];
          meshMaterials.forEach((material) => materials.add(material));
        }
      });
      geometries.forEach((geometry) => geometry.dispose());
      materials.forEach((material) => material.dispose());
      renderer.dispose();
    };

    const onContextLost = (event: Event) => {
      event.preventDefault();
      window.cancelAnimationFrame(frameId);
      disposeResources();
      setWebglAvailable(false);
    };
    canvas.addEventListener('webglcontextlost', onContextLost);

    return () => {
      window.cancelAnimationFrame(frameId);
      resizeObserver.disconnect();
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerup', stopDragging);
      canvas.removeEventListener('pointercancel', stopDragging);
      canvas.removeEventListener('lostpointercapture', stopDragging);
      canvas.removeEventListener('webglcontextlost', onContextLost);
      disposeResources();
    };
  }, []);

  if (webglAvailable === false) return <RadarHero3D />;

  return (
    <div ref={containerRef} className="emergency-globe">
      <canvas
        ref={canvasRef}
        className="emergency-globe-canvas"
        aria-label="Interactive 3D PulseGuard emergency response mesh globe. Drag to rotate."
        role="img"
      />
      <div className="radar-status">
        <span className="radar-status-dot" />
        PULSEGUARD MESH <span className="text-emerald-300">LIVE</span>
      </div>
      <div className="radar-caption">
        <span>EMERGENCY RESPONSE NETWORK</span>
        <span className="font-mono text-cyan-300">DRAG TO ROTATE</span>
      </div>
    </div>
  );
}
