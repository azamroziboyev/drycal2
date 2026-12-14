import React, { useEffect, useRef, useState, useCallback } from 'react';
import * as THREE from 'three';
import { ChamberPointId, ChamberPointData } from '../types';
import { CheckCircle2, CircleAlert, Maximize2, DoorOpen, DoorClosed, RotateCw } from 'lucide-react';

// Pre-allocated math helpers (zero GC inside animation / event loops)
const _axisX = new THREE.Vector3(1, 0, 0);
const _axisY = new THREE.Vector3(0, 1, 0);
const _axisZ = new THREE.Vector3(0, 0, 1);
const _deltaQuat = new THREE.Quaternion();
const _syncEuler = new THREE.Euler(0, 0, 0, 'XYZ');
const INITIAL_EULER = new THREE.Euler(0, -0.28, 0, 'XYZ');
const INITIAL_QUATERNION = new THREE.Quaternion().setFromEuler(INITIAL_EULER);

interface ChamberCube3DProps {
  pointsData: ChamberPointData[];
  selectedPointId: ChamberPointId | null;
  onSelectPoint: (id: ChamberPointId) => void;
  className?: string;
}

export const ChamberCube3D: React.FC<ChamberCube3DProps> = ({
  pointsData,
  selectedPointId,
  onSelectPoint,
  className = '',
}) => {
  const mountRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<THREE.Scene | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const pointsGroupRef = useRef<THREE.Group | null>(null);
  const cubeMeshRef = useRef<THREE.Group | null>(null);
  const doorPivotRef = useRef<THREE.Group | null>(null);
  const sphereMeshesRef = useRef<Map<ChamberPointId, THREE.Mesh>>(new Map());
  const haloMeshesRef = useRef<Map<ChamberPointId, THREE.Mesh>>(new Map());
  const spriteMaterialsRef = useRef<Map<ChamberPointId, THREE.SpriteMaterial>>(new Map());

  const [hoveredPoint, setHoveredPoint] = useState<ChamberPointId | null>(null);
  const [isDoorOpen, setIsDoorOpen] = useState(true);
  const isDoorOpenRef = useRef(true);
  const isDraggingRef = useRef(false);
  const dragModeRef = useRef<'xy' | 'z'>('xy');
  const dragStartPositionRef = useRef({ x: 0, y: 0 });
  const previousMousePositionRef = useRef({ x: 0, y: 0 });
  const previousPinchAngleRef = useRef<number | null>(null);
  const rotationGroupRef = useRef<THREE.Group | null>(null);
  const targetQuaternionRef = useRef<THREE.Quaternion>(INITIAL_QUATERNION.clone());
  const objectEulerRef = useRef<THREE.Euler>(INITIAL_EULER.clone());
  const angularVelocityRef = useRef<{ x: number; y: number; z: number }>({ x: 0, y: 0, z: 0 });

  // Refs for zero-rerender X, Y, Z slider & angle readout sync
  const sliderXRef = useRef<HTMLInputElement>(null);
  const sliderYRef = useRef<HTMLInputElement>(null);
  const sliderZRef = useRef<HTMLInputElement>(null);
  const labelXRef = useRef<HTMLSpanElement>(null);
  const labelYRef = useRef<HTMLSpanElement>(null);
  const labelZRef = useRef<HTMLSpanElement>(null);

  // Dark mode detection and listener
  const [isDarkMode, setIsDarkMode] = useState<boolean>(() => {
    if (typeof document !== 'undefined') {
      return document.documentElement.classList.contains('dark');
    }
    return false;
  });

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const updateTheme = () => {
      setIsDarkMode(document.documentElement.classList.contains('dark'));
    };
    updateTheme();
    const observer = new MutationObserver(updateTheme);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    isDoorOpenRef.current = isDoorOpen;
  }, [isDoorOpen]);

  // Helper to determine if point has entered values
  const isPointEntered = useCallback(
    (id: ChamberPointId) => {
      const pt = pointsData.find((p) => p.id === id);
      if (!pt) return false;
      return pt.rows.some((r) => r.tStd !== '' && !isNaN(Number(String(r.tStd).replace(',', '.'))));
    },
    [pointsData]
  );

  // Helper to draw point label texture
  const createLabelTexture = useCallback((label: string, entered: boolean, isSelected: boolean) => {
    const canvas = document.createElement('canvas');
    canvas.width = 128;
    canvas.height = 64;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.fillStyle = isSelected
        ? 'rgba(37, 99, 235, 0.95)'
        : entered
        ? 'rgba(16, 185, 129, 0.95)'
        : 'rgba(30, 41, 59, 0.9)';
      if (ctx.roundRect) {
        ctx.roundRect(10, 10, 108, 44, 8);
      } else {
        ctx.rect(10, 10, 108, 44);
      }
      ctx.fill();
      ctx.strokeStyle = isSelected ? '#1d4ed8' : entered ? '#059669' : '#475569';
      ctx.lineWidth = 3;
      ctx.stroke();

      ctx.font = 'bold 24px Arial, sans-serif';
      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, 64, 32);
    }
    return new THREE.CanvasTexture(canvas);
  }, []);

  // Helper to create control panel texture (top header of drying oven)
  const createControlPanelTexture = useCallback(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 96;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      // Brushed slate panel background
      ctx.fillStyle = '#1e293b';
      ctx.fillRect(0, 0, 512, 96);
      ctx.strokeStyle = '#475569';
      ctx.lineWidth = 4;
      ctx.strokeRect(2, 2, 508, 92);

      // Brand / Model label on left
      ctx.fillStyle = '#e2e8f0';
      ctx.font = 'bold 20px Arial, sans-serif';
      ctx.textAlign = 'left';
      ctx.fillText('RTOP-500Y', 24, 42);
      ctx.fillStyle = '#94a3b8';
      ctx.font = '14px Arial, sans-serif';
      ctx.fillText('QURITISH SHKAFI', 24, 68);

      // Digital LED temperature display in center
      ctx.fillStyle = '#090d16';
      ctx.fillRect(195, 16, 130, 64);
      ctx.strokeStyle = '#334155';
      ctx.lineWidth = 2;
      ctx.strokeRect(195, 16, 130, 64);

      ctx.fillStyle = '#10b981';
      ctx.font = 'bold 28px monospace';
      ctx.textAlign = 'center';
      ctx.fillText('30.0°C', 260, 56);

      // Status LEDs & buttons on right
      ctx.fillStyle = '#22c55e';
      ctx.beginPath();
      ctx.arc(365, 36, 7, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#f59e0b';
      ctx.beginPath();
      ctx.arc(365, 62, 7, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#cbd5e1';
      ctx.font = '12px Arial, sans-serif';
      ctx.textAlign = 'left';
      ctx.fillText('RUN', 380, 40);
      ctx.fillText('HEAT', 380, 66);

      // Power switch button
      ctx.fillStyle = '#ef4444';
      ctx.fillRect(445, 28, 38, 40);
      ctx.strokeStyle = '#fca5a5';
      ctx.lineWidth = 2;
      ctx.strokeRect(445, 28, 38, 40);
    }
    return new THREE.CanvasTexture(canvas);
  }, []);

  // Build 3D Scene once
  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const width = container.clientWidth || 500;
    const height = container.clientHeight || 420;

    // 1. Scene with background based on light / dark mode
    const isDark = document.documentElement.classList.contains('dark');
    const bgColor = isDark ? 0x0f172a : 0xffffff;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(bgColor);
    sceneRef.current = scene;

    // 2. Camera
    const camera = new THREE.PerspectiveCamera(44, width / height, 0.1, 100);
    camera.position.set(4.2, 2.5, 5.7);
    camera.lookAt(0, -0.05, 0);
    cameraRef.current = camera;

    // 3. Renderer
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
    renderer.setClearColor(bgColor, 1);
    renderer.setSize(width, height);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.shadowMap.enabled = false;
    rendererRef.current = renderer;

    while (container.firstChild) {
      container.removeChild(container.firstChild);
    }
    container.appendChild(renderer.domElement);

    // 4. Lights
    const ambientLight = new THREE.AmbientLight(0xffffff, 0.85);
    scene.add(ambientLight);

    const hemiLight = new THREE.HemisphereLight(0xffffff, 0x94a3b8, 0.45);
    scene.add(hemiLight);

    const dirLight1 = new THREE.DirectionalLight(0xffffff, 1.1);
    dirLight1.position.set(6, 10, 8);
    scene.add(dirLight1);

    const dirLight2 = new THREE.DirectionalLight(0x93c5fd, 0.6);
    dirLight2.position.set(-6, -6, -6);
    scene.add(dirLight2);

    // 5. Root rotation group (supports smooth 3-axis X, Y, Z quaternion rotation)
    const rotGroup = new THREE.Group();
    rotGroup.quaternion.copy(targetQuaternionRef.current);
    scene.add(rotGroup);
    rotationGroupRef.current = rotGroup;

    // 6. Drying Oven Cabinet & Inner Chamber Group
    const cubeGroup = new THREE.Group();
    rotGroup.add(cubeGroup);
    cubeMeshRef.current = cubeGroup;

    const boxSize = 2.4;
    const half = boxSize / 2; // 1.2

    // 6a. Inner working chamber volume (translucent glass blue)
    const boxGeo = new THREE.BoxGeometry(boxSize, boxSize, boxSize);
    const boxMat = new THREE.MeshPhysicalMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.07,
      roughness: 0.2,
      metalness: 0.05,
      clearcoat: 0.8,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const boxMesh = new THREE.Mesh(boxGeo, boxMat);
    cubeGroup.add(boxMesh);

    // Inner chamber wireframe edges
    const edgesGeo = new THREE.EdgesGeometry(boxGeo);
    const edgesMat = new THREE.LineBasicMaterial({
      color: 0x0284c7,
      linewidth: 2,
      transparent: true,
      opacity: 0.85,
    });
    const wireframe = new THREE.LineSegments(edgesGeo, edgesMat);
    cubeGroup.add(wireframe);

    // 6b. Outer Cabinet Structural Pillars & Frame (gives real drying oven cabinet look)
    const cabinetFrameMat = new THREE.MeshStandardMaterial({
      color: 0xcbd5e1,
      roughness: 0.35,
      metalness: 0.45,
    });
    const darkTrimMat = new THREE.MeshStandardMaterial({
      color: 0x334155,
      roughness: 0.4,
      metalness: 0.5,
    });

    const pillarThickness = 0.1;
    const cabinetWidth = boxSize + pillarThickness * 2; // 2.6
    const pillarGeo = new THREE.BoxGeometry(pillarThickness, boxSize + 0.12, pillarThickness);

    const pillarCoords: [number, number][] = [
      [-half - pillarThickness / 2, half + pillarThickness / 2],
      [half + pillarThickness / 2, half + pillarThickness / 2],
      [-half - pillarThickness / 2, -half - pillarThickness / 2],
      [half + pillarThickness / 2, -half - pillarThickness / 2],
    ];
    pillarCoords.forEach(([px, pz]) => {
      const pillar = new THREE.Mesh(pillarGeo, cabinetFrameMat);
      pillar.position.set(px, 0, pz);
      cubeGroup.add(pillar);
    });

    // Bottom base plinth of cabinet
    const baseGeo = new THREE.BoxGeometry(cabinetWidth, 0.14, cabinetWidth);
    const baseMesh = new THREE.Mesh(baseGeo, cabinetFrameMat);
    baseMesh.position.set(0, -half - 0.07, 0);
    cubeGroup.add(baseMesh);

    // 4 Cabinet Feet
    const footGeo = new THREE.CylinderGeometry(0.09, 0.07, 0.16, 16);
    const footCoords: [number, number][] = [
      [-half + 0.1, half - 0.1],
      [half - 0.1, half - 0.1],
      [-half + 0.1, -half + 0.1],
      [half - 0.1, -half + 0.1],
    ];
    footCoords.forEach(([fx, fz]) => {
      const foot = new THREE.Mesh(footGeo, darkTrimMat);
      foot.position.set(fx, -half - 0.22, fz);
      cubeGroup.add(foot);
    });

    // Top Control Panel Header of Drying Oven
    const topHeaderHeight = 0.36;
    const panelTexture = createControlPanelTexture();
    const topMaterials = [
      cabinetFrameMat, // right
      cabinetFrameMat, // left
      cabinetFrameMat, // top
      cabinetFrameMat, // bottom
      new THREE.MeshBasicMaterial({ map: panelTexture }), // front control panel
      cabinetFrameMat, // back
    ];
    const topHeaderGeo = new THREE.BoxGeometry(cabinetWidth, topHeaderHeight, cabinetWidth);
    const topHeaderMesh = new THREE.Mesh(topHeaderGeo, topMaterials);
    topHeaderMesh.position.set(0, half + topHeaderHeight / 2 + 0.04, 0);
    cubeGroup.add(topHeaderMesh);

    // Subtle back & side translucent walls of cabinet
    const sideWallMat = new THREE.MeshPhysicalMaterial({
      color: 0x94a3b8,
      transparent: true,
      opacity: 0.12,
      roughness: 0.3,
      metalness: 0.2,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const backWall = new THREE.Mesh(new THREE.PlaneGeometry(boxSize, boxSize), sideWallMat);
    backWall.position.set(0, 0, -half - 0.01);
    cubeGroup.add(backWall);

    // 6c. Internal Wire Shelves (2 shelves inside the drying oven)
    const shelfLevels = [-0.55, 0.55];
    const shelfLineMat = new THREE.LineBasicMaterial({
      color: 0x94a3b8,
      transparent: true,
      opacity: 0.65,
    });
    shelfLevels.forEach((sy) => {
      const shelfPts: THREE.Vector3[] = [];
      // Outer border of shelf
      shelfPts.push(new THREE.Vector3(-half + 0.05, sy, -half + 0.05));
      shelfPts.push(new THREE.Vector3(half - 0.05, sy, -half + 0.05));
      shelfPts.push(new THREE.Vector3(half - 0.05, sy, -half + 0.05));
      shelfPts.push(new THREE.Vector3(half - 0.05, sy, half - 0.05));
      shelfPts.push(new THREE.Vector3(half - 0.05, sy, half - 0.05));
      shelfPts.push(new THREE.Vector3(-half + 0.05, sy, half - 0.05));
      shelfPts.push(new THREE.Vector3(-half + 0.05, sy, half - 0.05));
      shelfPts.push(new THREE.Vector3(-half + 0.05, sy, -half + 0.05));

      // Grid bars along X
      for (let gx = -0.9; gx <= 0.91; gx += 0.3) {
        shelfPts.push(new THREE.Vector3(gx, sy, -half + 0.05));
        shelfPts.push(new THREE.Vector3(gx, sy, half - 0.05));
      }
      const shelfGeo = new THREE.BufferGeometry().setFromPoints(shelfPts);
      const shelfLines = new THREE.LineSegments(shelfGeo, shelfLineMat);
      cubeGroup.add(shelfLines);
    });

    // 6d. Hinged Front Cabinet Door ("Eshik")
    // Pivot placed at front-left edge of the cabinet so it swings open to the left
    const doorPivot = new THREE.Group();
    doorPivot.position.set(-half - 0.05, 0, half + 0.06);
    doorPivot.rotation.y = -0.62; // Open ~35 degrees by default so it clearly looks like a door
    cubeGroup.add(doorPivot);
    doorPivotRef.current = doorPivot;

    const doorWidth = cabinetWidth; // 2.6
    const doorHeight = boxSize + 0.08; // 2.48
    const doorDepth = 0.07;
    const railWidth = 0.24;

    const doorFrameMat = new THREE.MeshStandardMaterial({
      color: 0x64748b,
      roughness: 0.3,
      metalness: 0.55,
    });

    // Left vertical door stile
    const leftStile = new THREE.Mesh(
      new THREE.BoxGeometry(railWidth, doorHeight, doorDepth),
      doorFrameMat
    );
    leftStile.position.set(railWidth / 2, 0, 0);
    doorPivot.add(leftStile);

    // Right vertical door stile
    const rightStile = new THREE.Mesh(
      new THREE.BoxGeometry(railWidth, doorHeight, doorDepth),
      doorFrameMat
    );
    rightStile.position.set(doorWidth - railWidth / 2, 0, 0);
    doorPivot.add(rightStile);

    // Top horizontal door rail
    const topRail = new THREE.Mesh(
      new THREE.BoxGeometry(doorWidth - railWidth * 2, railWidth, doorDepth),
      doorFrameMat
    );
    topRail.position.set(doorWidth / 2, doorHeight / 2 - railWidth / 2, 0);
    doorPivot.add(topRail);

    // Bottom horizontal door rail
    const bottomRail = new THREE.Mesh(
      new THREE.BoxGeometry(doorWidth - railWidth * 2, railWidth, doorDepth),
      doorFrameMat
    );
    bottomRail.position.set(doorWidth / 2, -doorHeight / 2 + railWidth / 2, 0);
    doorPivot.add(bottomRail);

    // Door observation glass window in center
    const windowW = doorWidth - railWidth * 2;
    const windowH = doorHeight - railWidth * 2;
    const doorGlassGeo = new THREE.BoxGeometry(windowW, windowH, 0.02);
    const doorGlassMat = new THREE.MeshPhysicalMaterial({
      color: 0xbae6fd,
      transparent: true,
      opacity: 0.22,
      roughness: 0.1,
      metalness: 0.1,
      clearcoat: 1.0,
      depthWrite: false,
    });
    const doorGlass = new THREE.Mesh(doorGlassGeo, doorGlassMat);
    doorGlass.position.set(doorWidth / 2, 0, 0);
    doorPivot.add(doorGlass);

    // Door window border outline
    const windowEdges = new THREE.LineSegments(
      new THREE.EdgesGeometry(doorGlassGeo),
      new THREE.LineBasicMaterial({ color: 0x0284c7, transparent: true, opacity: 0.9 })
    );
    windowEdges.position.set(doorWidth / 2, 0, 0);
    doorPivot.add(windowEdges);

    // 2 Left Door Hinges
    const hingeGeo = new THREE.CylinderGeometry(0.055, 0.055, 0.22, 16);
    [-0.75, 0.75].forEach((hy) => {
      const hinge = new THREE.Mesh(hingeGeo, darkTrimMat);
      hinge.position.set(0.02, hy, 0.02);
      doorPivot.add(hinge);
    });

    // Right Vertical Door Handle (Tutqich)
    const handleMat = new THREE.MeshStandardMaterial({
      color: 0x1e293b,
      roughness: 0.25,
      metalness: 0.7,
    });
    const handleMountTop = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.06, 0.14), handleMat);
    handleMountTop.position.set(doorWidth - 0.12, 0.32, 0.09);
    doorPivot.add(handleMountTop);

    const handleMountBot = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.06, 0.14), handleMat);
    handleMountBot.position.set(doorWidth - 0.12, -0.32, 0.09);
    doorPivot.add(handleMountBot);

    const handleBar = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.78, 16), handleMat);
    handleBar.position.set(doorWidth - 0.12, 0, 0.16);
    doorPivot.add(handleBar);

    // 6e. Inner chamber diagonal reference lines to center N5
    const corners = [
      new THREE.Vector3(-1.2, 1.2, 1.2),
      new THREE.Vector3(1.2, 1.2, 1.2),
      new THREE.Vector3(1.2, 1.2, -1.2),
      new THREE.Vector3(-1.2, 1.2, -1.2),
      new THREE.Vector3(-1.2, -1.2, 1.2),
      new THREE.Vector3(1.2, -1.2, 1.2),
      new THREE.Vector3(1.2, -1.2, -1.2),
      new THREE.Vector3(-1.2, -1.2, -1.2),
    ];
    const centerVec = new THREE.Vector3(0, 0, 0);

    const diagPoints: THREE.Vector3[] = [];
    corners.forEach((c) => {
      diagPoints.push(c);
      diagPoints.push(centerVec);
    });
    const diagGeo = new THREE.BufferGeometry().setFromPoints(diagPoints);
    const diagMat = new THREE.LineDashedMaterial({
      color: 0x64748b,
      dashSize: 0.1,
      gapSize: 0.08,
      transparent: true,
      opacity: 0.55,
    });
    const diagLines = new THREE.LineSegments(diagGeo, diagMat);
    diagLines.computeLineDistances();
    cubeGroup.add(diagLines);

    // 7. Measurement points Group
    const pointsGroup = new THREE.Group();
    rotGroup.add(pointsGroup);
    pointsGroupRef.current = pointsGroup;

    // 8. Animation loop (smooth damped 3-axis quaternion rotation + door animation)
    let animationFrameId: number;
    let lastTime = performance.now();

    const animate = () => {
      animationFrameId = requestAnimationFrame(animate);
      const now = performance.now();
      const dt = Math.min((now - lastTime) / 1000, 0.05);
      lastTime = now;

      // Apply inertial glide around object X, Y, Z axes after drag release
      const vel = angularVelocityRef.current;
      if (!isDraggingRef.current && (Math.abs(vel.x) > 0.0001 || Math.abs(vel.y) > 0.0001 || Math.abs(vel.z) > 0.0001)) {
        if (Math.abs(vel.y) > 0.0001) {
          _deltaQuat.setFromAxisAngle(_axisY, vel.y);
          targetQuaternionRef.current.premultiply(_deltaQuat);
        }
        if (Math.abs(vel.x) > 0.0001) {
          _deltaQuat.setFromAxisAngle(_axisX, vel.x);
          targetQuaternionRef.current.premultiply(_deltaQuat);
        }
        if (Math.abs(vel.z) > 0.0001) {
          _deltaQuat.setFromAxisAngle(_axisZ, vel.z);
          targetQuaternionRef.current.premultiply(_deltaQuat);
        }
        targetQuaternionRef.current.normalize();
        objectEulerRef.current.setFromQuaternion(targetQuaternionRef.current, 'XYZ');

        // Keep slider DOM elements synced during inertial glide
        const degX = Math.round(THREE.MathUtils.radToDeg(objectEulerRef.current.x));
        const degY = Math.round(THREE.MathUtils.radToDeg(objectEulerRef.current.y));
        const degZ = Math.round(THREE.MathUtils.radToDeg(objectEulerRef.current.z));
        if (sliderXRef.current) sliderXRef.current.value = String(degX);
        if (sliderYRef.current) sliderYRef.current.value = String(degY);
        if (sliderZRef.current) sliderZRef.current.value = String(degZ);
        if (labelXRef.current) labelXRef.current.textContent = `${degX}°`;
        if (labelYRef.current) labelYRef.current.textContent = `${degY}°`;
        if (labelZRef.current) labelZRef.current.textContent = `${degZ}°`;

        const decay = Math.exp(-8 * dt);
        vel.x *= decay;
        vel.y *= decay;
        vel.z *= decay;
      }

      // Smoothly slerp cube rotation toward target quaternion
      if (rotationGroupRef.current) {
        const slerpFactor = 1 - Math.exp(-16 * dt);
        rotationGroupRef.current.quaternion.slerp(targetQuaternionRef.current, slerpFactor);
        rotationGroupRef.current.updateMatrixWorld(true);
      }

      // Smoothly animate front door angle when toggled open/closed
      if (doorPivotRef.current) {
        const targetDoorAngle = isDoorOpenRef.current ? -0.62 : 0;
        doorPivotRef.current.rotation.y += (targetDoorAngle - doorPivotRef.current.rotation.y) * Math.min(1, 10 * dt);
      }

      // Halos should always billboard face camera
      haloMeshesRef.current.forEach((halo) => {
        halo.lookAt(camera.position);
      });

      renderer.render(scene, camera);
    };

    animate();

    // 9. Resize observer
    const handleResize = () => {
      if (!container || !rendererRef.current || !cameraRef.current) return;
      const w = container.clientWidth || 500;
      const h = container.clientHeight || 420;
      cameraRef.current.aspect = w / h;
      cameraRef.current.updateProjectionMatrix();
      rendererRef.current.setSize(w, h);
    };

    const resizeObserver = new ResizeObserver(handleResize);
    resizeObserver.observe(container);

    // Cleanup
    return () => {
      cancelAnimationFrame(animationFrameId);
      resizeObserver.disconnect();
      renderer.dispose();
      while (container.firstChild) {
        container.removeChild(container.firstChild);
      }
    };
  }, [createLabelTexture, createControlPanelTexture]);

  // Update point sphere colors, halos, and label sprites dynamically when data changes or point selected
  useEffect(() => {
    sphereMeshesRef.current.forEach((mesh, id) => {
      const entered = isPointEntered(id);
      const isSelected = selectedPointId === id;
      const mat = mesh.material as THREE.MeshStandardMaterial;

      if (isSelected) {
        mat.color.setHex(0x2563eb); // Primary blue
        mat.emissive.setHex(0x1d4ed8);
      } else if (entered) {
        mat.color.setHex(0x10b981); // Emerald green
        mat.emissive.setHex(0x047857);
      } else {
        mat.color.setHex(0x64748b); // Slate
        mat.emissive.setHex(0x1e293b);
      }
    });

    haloMeshesRef.current.forEach((halo, id) => {
      const entered = isPointEntered(id);
      const isSelected = selectedPointId === id;
      const mat = halo.material as THREE.MeshBasicMaterial;

      if (isSelected) {
        mat.color.setHex(0x2563eb);
        mat.opacity = 0.85;
      } else if (entered) {
        mat.color.setHex(0x10b981);
        mat.opacity = 0.65;
      } else {
        mat.color.setHex(0x64748b);
        mat.opacity = 0.35;
      }
    });

    spriteMaterialsRef.current.forEach((spriteMat, id) => {
      const pt = pointsData.find((p) => p.id === id);
      if (!pt) return;
      const entered = isPointEntered(id);
      const isSelected = selectedPointId === id;
      const labelText = pt.id + (pt.isCenter ? ' (M)' : '');
      const oldMap = spriteMat.map;
      spriteMat.map = createLabelTexture(labelText, entered, isSelected);
      spriteMat.needsUpdate = true;
      if (oldMap) oldMap.dispose();
    });
  }, [selectedPointId, pointsData, isPointEntered, createLabelTexture]);

  // Dynamically update Three.js background when theme mode changes
  useEffect(() => {
    if (!sceneRef.current || !rendererRef.current) return;
    const bgColor = isDarkMode ? 0x0f172a : 0xffffff;
    sceneRef.current.background = new THREE.Color(bgColor);
    rendererRef.current.setClearColor(bgColor, 1);
  }, [isDarkMode]);

  // Re-create measurement points whenever pointsData changes (9, 15, or 27 points scheme)
  useEffect(() => {
    const pointsGroup = pointsGroupRef.current;
    const camera = cameraRef.current;
    if (!pointsGroup || !camera) return;

    while (pointsGroup.children.length > 0) {
      const obj = pointsGroup.children[0];
      pointsGroup.remove(obj);
    }

    sphereMeshesRef.current.clear();
    haloMeshesRef.current.clear();
    spriteMaterialsRef.current.clear();

    pointsData.forEach((pt) => {
      const isCenter = pt.isCenter;
      const radius = isCenter ? 0.22 : 0.17;
      const sphereGeo = new THREE.SphereGeometry(radius, 32, 32);

      const sphereMat = new THREE.MeshStandardMaterial({
        color: 0x64748b,
        emissive: 0x1e293b,
        roughness: 0.3,
        metalness: 0.3,
      });

      const sphere = new THREE.Mesh(sphereGeo, sphereMat);
      sphere.position.set(...pt.coord);
      sphere.userData = { id: pt.id, name: pt.nameUz, isCenter };
      pointsGroup.add(sphere);
      sphereMeshesRef.current.set(pt.id, sphere);

      const haloGeo = new THREE.RingGeometry(radius * 1.25, radius * 1.55, 32);
      const haloMat = new THREE.MeshBasicMaterial({
        color: 0x64748b,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.35,
      });
      const halo = new THREE.Mesh(haloGeo, haloMat);
      halo.position.set(...pt.coord);
      halo.lookAt(camera.position);
      pointsGroup.add(halo);
      haloMeshesRef.current.set(pt.id, halo);

      const labelText = pt.id + (isCenter ? ' (M)' : '');
      const texture = createLabelTexture(labelText, false, false);
      const spriteMat = new THREE.SpriteMaterial({ map: texture, transparent: true });
      const sprite = new THREE.Sprite(spriteMat);
      const isTopPoint = pt.coord[1] > 0.1;
      const labelOffsetY = isCenter ? 0.38 : isTopPoint ? -0.32 : 0.32;
      sprite.position.set(pt.coord[0], pt.coord[1] + labelOffsetY, pt.coord[2]);
      sprite.scale.set(0.65, 0.32, 1);
      pointsGroup.add(sprite);
      spriteMaterialsRef.current.set(pt.id, spriteMat);
    });
  }, [pointsData, createLabelTexture]);

  // Sync X, Y, Z slider inputs & labels directly without triggering React re-renders
  const syncAxisSlidersFromQuat = useCallback(() => {
    _syncEuler.setFromQuaternion(targetQuaternionRef.current, 'XYZ');
    objectEulerRef.current.copy(_syncEuler);

    const degX = Math.round(THREE.MathUtils.radToDeg(_syncEuler.x));
    const degY = Math.round(THREE.MathUtils.radToDeg(_syncEuler.y));
    const degZ = Math.round(THREE.MathUtils.radToDeg(_syncEuler.z));

    if (sliderXRef.current) sliderXRef.current.value = String(degX);
    if (sliderYRef.current) sliderYRef.current.value = String(degY);
    if (sliderZRef.current) sliderZRef.current.value = String(degZ);
    if (labelXRef.current) labelXRef.current.textContent = `${degX}°`;
    if (labelYRef.current) labelYRef.current.textContent = `${degY}°`;
    if (labelZRef.current) labelZRef.current.textContent = `${degZ}°`;
  }, []);

  // Rotate the object directly around scene/object X, Y, Z axes (camera stays completely fixed)
  const applyObjectAxisRotation = useCallback(
    (deltaX: number, deltaY: number, isZAxis: boolean) => {
      const speed = 0.011;
      if (isZAxis) {
        const zAngle = -deltaX * speed;
        _deltaQuat.setFromAxisAngle(_axisZ, zAngle);
        targetQuaternionRef.current.premultiply(_deltaQuat).normalize();
        angularVelocityRef.current = { x: 0, y: 0, z: zAngle * 0.35 };
      } else {
        const yAngle = deltaX * speed;
        const xAngle = deltaY * speed;
        if (Math.abs(yAngle) > 0) {
          _deltaQuat.setFromAxisAngle(_axisY, yAngle);
          targetQuaternionRef.current.premultiply(_deltaQuat);
        }
        if (Math.abs(xAngle) > 0) {
          _deltaQuat.setFromAxisAngle(_axisX, xAngle);
          targetQuaternionRef.current.premultiply(_deltaQuat);
        }
        targetQuaternionRef.current.normalize();
        angularVelocityRef.current = {
          x: xAngle * 0.35,
          y: yAngle * 0.35,
          z: 0,
        };
      }
      syncAxisSlidersFromQuat();
    },
    [syncAxisSlidersFromQuat]
  );

  // Set explicit X, Y, or Z angle from sliders
  const handleAxisSliderChange = (axis: 'x' | 'y' | 'z', degrees: number) => {
    angularVelocityRef.current = { x: 0, y: 0, z: 0 };
    const rad = THREE.MathUtils.degToRad(degrees);
    objectEulerRef.current[axis] = rad;
    targetQuaternionRef.current.setFromEuler(objectEulerRef.current).normalize();

    if (axis === 'x' && labelXRef.current) labelXRef.current.textContent = `${degrees}°`;
    if (axis === 'y' && labelYRef.current) labelYRef.current.textContent = `${degrees}°`;
    if (axis === 'z' && labelZRef.current) labelZRef.current.textContent = `${degrees}°`;
  };

  // Mouse Drag Rotation (rotates the object itself around X, Y, and Z axes) & Raycasting for Point Click
  const handleMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    isDraggingRef.current = true;
    dragModeRef.current = e.button === 2 || e.shiftKey || e.ctrlKey || e.altKey ? 'z' : 'xy';
    angularVelocityRef.current = { x: 0, y: 0, z: 0 };
    dragStartPositionRef.current = { x: e.clientX, y: e.clientY };
    previousMousePositionRef.current = { x: e.clientX, y: e.clientY };
  };

  const handleMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    const container = mountRef.current;
    if (!container || !cameraRef.current || !sceneRef.current) return;

    if (isDraggingRef.current) {
      const deltaX = e.clientX - previousMousePositionRef.current.x;
      const deltaY = e.clientY - previousMousePositionRef.current.y;
      const isZAxis = dragModeRef.current === 'z' || e.shiftKey || (e.buttons & 2) !== 0;

      applyObjectAxisRotation(deltaX, deltaY, isZAxis);

      previousMousePositionRef.current = { x: e.clientX, y: e.clientY };
      return;
    }

    // Raycast for hover
    const rect = container.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    const y = -((e.clientY - rect.top) / rect.height) * 2 + 1;

    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(new THREE.Vector2(x, y), cameraRef.current);

    const spheres = Array.from(sphereMeshesRef.current.values());
    const intersects = raycaster.intersectObjects(spheres, false);

    if (intersects.length > 0) {
      const id = intersects[0].object.userData.id as ChamberPointId;
      setHoveredPoint(id);
      container.style.cursor = 'pointer';
    } else {
      setHoveredPoint(null);
      container.style.cursor = 'grab';
    }
  };

  const handleMouseUp = (e: React.MouseEvent<HTMLDivElement>) => {
    const container = mountRef.current;
    if (!container || !cameraRef.current) {
      isDraggingRef.current = false;
      return;
    }

    // If it was just a left-click (not a drag), trigger point selection
    const dx = Math.abs(e.clientX - dragStartPositionRef.current.x);
    const dy = Math.abs(e.clientY - dragStartPositionRef.current.y);

    if (e.button === 0 && dx < 6 && dy < 6) {
      const rect = container.getBoundingClientRect();
      const x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      const y = -((e.clientY - rect.top) / rect.height) * 2 + 1;

      const raycaster = new THREE.Raycaster();
      raycaster.setFromCamera(new THREE.Vector2(x, y), cameraRef.current);

      const spheres = Array.from(sphereMeshesRef.current.values());
      const intersects = raycaster.intersectObjects(spheres, false);

      if (intersects.length > 0) {
        const id = intersects[0].object.userData.id as ChamberPointId;
        onSelectPoint(id);
      }
    }

    isDraggingRef.current = false;
  };

  // Mobile Touch Gestures (1-finger X/Y object rotation, 2-finger Z-axis twist & tap selection)
  const handleTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    angularVelocityRef.current = { x: 0, y: 0, z: 0 };
    if (e.touches.length === 1) {
      const touch = e.touches[0];
      isDraggingRef.current = true;
      dragModeRef.current = 'xy';
      previousPinchAngleRef.current = null;
      dragStartPositionRef.current = { x: touch.clientX, y: touch.clientY };
      previousMousePositionRef.current = { x: touch.clientX, y: touch.clientY };
    } else if (e.touches.length === 2) {
      isDraggingRef.current = true;
      dragModeRef.current = 'z';
      const dx = e.touches[1].clientX - e.touches[0].clientX;
      const dy = e.touches[1].clientY - e.touches[0].clientY;
      previousPinchAngleRef.current = Math.atan2(dy, dx);
    }
  };

  const handleTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    if (!isDraggingRef.current) return;

    if (e.touches.length === 1 && dragModeRef.current === 'xy') {
      const touch = e.touches[0];
      const deltaX = touch.clientX - previousMousePositionRef.current.x;
      const deltaY = touch.clientY - previousMousePositionRef.current.y;

      applyObjectAxisRotation(deltaX, deltaY, false);

      previousMousePositionRef.current = { x: touch.clientX, y: touch.clientY };
    } else if (e.touches.length === 2 && previousPinchAngleRef.current !== null) {
      const dx = e.touches[1].clientX - e.touches[0].clientX;
      const dy = e.touches[1].clientY - e.touches[0].clientY;
      const currentAngle = Math.atan2(dy, dx);
      let deltaAngle = currentAngle - previousPinchAngleRef.current;

      while (deltaAngle > Math.PI) deltaAngle -= Math.PI * 2;
      while (deltaAngle < -Math.PI) deltaAngle += Math.PI * 2;

      _deltaQuat.setFromAxisAngle(_axisZ, -deltaAngle);
      targetQuaternionRef.current.premultiply(_deltaQuat).normalize();
      angularVelocityRef.current = { x: 0, y: 0, z: -deltaAngle * 0.3 };
      syncAxisSlidersFromQuat();

      previousPinchAngleRef.current = currentAngle;
    }
  };

  const handleTouchEnd = (e: React.TouchEvent<HTMLDivElement>) => {
    const container = mountRef.current;
    if (!container || !cameraRef.current) {
      isDraggingRef.current = false;
      previousPinchAngleRef.current = null;
      return;
    }

    // Tap detection on mobile touch screen (only when 1-finger tap)
    if (e.touches.length === 0 && dragModeRef.current === 'xy') {
      const touch = e.changedTouches[0];
      if (touch) {
        const dx = Math.abs(touch.clientX - dragStartPositionRef.current.x);
        const dy = Math.abs(touch.clientY - dragStartPositionRef.current.y);

        if (dx < 12 && dy < 12) {
          const rect = container.getBoundingClientRect();
          const x = ((touch.clientX - rect.left) / rect.width) * 2 - 1;
          const y = -((touch.clientY - rect.top) / rect.height) * 2 + 1;

          const raycaster = new THREE.Raycaster();
          raycaster.setFromCamera(new THREE.Vector2(x, y), cameraRef.current);

          const spheres = Array.from(sphereMeshesRef.current.values());
          const intersects = raycaster.intersectObjects(spheres, false);

          if (intersects.length > 0) {
            const id = intersects[0].object.userData.id as ChamberPointId;
            onSelectPoint(id);
          }
        }
      }
    }

    if (e.touches.length === 0) {
      isDraggingRef.current = false;
      previousPinchAngleRef.current = null;
    }
  };

  // Quick axis rotation buttons around the object's local X, Y, Z axes
  const rotateAxis = (axis: 'x' | 'y' | 'z', angle: number = Math.PI / 4) => {
    angularVelocityRef.current = { x: 0, y: 0, z: 0 };
    const axisVec = axis === 'x' ? _axisX : axis === 'y' ? _axisY : _axisZ;
    _deltaQuat.setFromAxisAngle(axisVec, angle);
    targetQuaternionRef.current.multiply(_deltaQuat).normalize();
    syncAxisSlidersFromQuat();
  };

  // Reset orientation
  const resetOrientation = () => {
    angularVelocityRef.current = { x: 0, y: 0, z: 0 };
    objectEulerRef.current.copy(INITIAL_EULER);
    targetQuaternionRef.current.copy(INITIAL_QUATERNION);
    syncAxisSlidersFromQuat();
  };

  // Stats calculation for display
  const enteredCount = pointsData.filter((p) =>
    p.rows.some((r) => r.tStd !== '' && !isNaN(Number(String(r.tStd).replace(',', '.'))))
  ).length;

  const activeHoverPointData = hoveredPoint
    ? pointsData.find((p) => p.id === hoveredPoint)
    : null;

  return (
    <div
      className={`relative flex flex-col rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-slate-100 shadow-sm overflow-hidden transition-colors ${className}`}
    >
      {/* Header bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 z-10 transition-colors">
        <div className="flex items-center gap-2 min-w-0">
          <div className="w-2.5 h-2.5 rounded-full bg-emerald-500 shrink-0" />
          <span className="font-semibold text-xs sm:text-sm tracking-wide text-slate-800 dark:text-slate-100 truncate">
            Quritish Shkafi 3D Modeli (9 Nuqta)
          </span>
          <span className="text-xs px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 font-mono whitespace-nowrap shrink-0">
            {enteredCount}/9 to'ldirildi
          </span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0 flex-wrap">
          <div
            className="flex items-center rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 overflow-hidden"
            title="X, Y, Z o'qlari bo'ylab 45° aylantirish (yoki Shift / O'ng tugma bilan Z o'qi bo'ylab burish)"
          >
            <button
              type="button"
              onClick={() => rotateAxis('x')}
              title="X o'qi bo'ylab aylantirish"
              className="px-2 py-1 text-[11px] font-bold font-mono text-rose-600 dark:text-rose-400 hover:bg-slate-200/70 dark:hover:bg-slate-700 transition cursor-pointer flex items-center gap-0.5"
            >
              <RotateCw className="w-3 h-3" />X
            </button>
            <button
              type="button"
              onClick={() => rotateAxis('y')}
              title="Y o'qi bo'ylab aylantirish"
              className="px-2 py-1 text-[11px] font-bold font-mono text-emerald-600 dark:text-emerald-400 border-l border-slate-200 dark:border-slate-700 hover:bg-slate-200/70 dark:hover:bg-slate-700 transition cursor-pointer flex items-center gap-0.5"
            >
              <RotateCw className="w-3 h-3" />Y
            </button>
            <button
              type="button"
              onClick={() => rotateAxis('z')}
              title="Z o'qi bo'ylab aylantirish"
              className="px-2 py-1 text-[11px] font-bold font-mono text-blue-600 dark:text-blue-400 border-l border-slate-200 dark:border-slate-700 hover:bg-slate-200/70 dark:hover:bg-slate-700 transition cursor-pointer flex items-center gap-0.5"
            >
              <RotateCw className="w-3 h-3" />Z
            </button>
          </div>

          <button
            type="button"
            onClick={() => setIsDoorOpen((prev) => !prev)}
            title={isDoorOpen ? 'Shkaf eshigini yopish' : 'Shkaf eshigini ochish'}
            className={`px-2.5 py-1 text-xs rounded-lg border flex items-center space-x-1.5 whitespace-nowrap transition-all cursor-pointer ${
              isDoorOpen
                ? 'bg-blue-50 dark:bg-blue-950/40 border-blue-200 dark:border-blue-800 text-blue-700 dark:text-blue-300'
                : 'bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-700'
            }`}
          >
            {isDoorOpen ? (
              <DoorOpen className="w-3.5 h-3.5 shrink-0" />
            ) : (
              <DoorClosed className="w-3.5 h-3.5 shrink-0" />
            )}
            <span>{isDoorOpen ? 'Eshik: Ochiq' : 'Eshik: Yopiq'}</span>
          </button>

          <button
            type="button"
            onClick={resetOrientation}
            title="Dastlabki holatga qaytarish"
            className="p-1.5 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-700 transition cursor-pointer"
          >
            <Maximize2 className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* 3D Canvas Mount - Touch and Mouse Responsive */}
      <div
        ref={mountRef}
        data-testid="chamber-cube-canvas"
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
        onContextMenu={(e) => e.preventDefault()}
        onMouseLeave={() => {
          isDraggingRef.current = false;
        }}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        onTouchCancel={() => {
          isDraggingRef.current = false;
          previousPinchAngleRef.current = null;
        }}
        style={{ touchAction: 'none' }}
        className="w-full h-[380px] sm:h-[420px] bg-white dark:bg-slate-900 cursor-grab active:cursor-grabbing relative select-none touch-none transition-colors"
      />

      {/* Floating Hover Tooltip */}
      {activeHoverPointData && (
        <div className="absolute top-14 left-4 z-20 pointer-events-none bg-white/95 dark:bg-slate-800/95 border border-slate-200 dark:border-slate-700 rounded-xl px-3.5 py-2 shadow-lg max-w-xs transition-all">
          <div className="flex items-center space-x-2">
            <span
              className={`w-2.5 h-2.5 rounded-full ${
                isPointEntered(activeHoverPointData.id) ? 'bg-emerald-500' : 'bg-slate-400'
              }`}
            />
            <span className="font-bold text-sm text-slate-900 dark:text-white">
              {activeHoverPointData.id} - {activeHoverPointData.nameUz}
            </span>
          </div>
          <p className="text-xs text-slate-600 dark:text-slate-300 mt-0.5">{activeHoverPointData.positionDesc}</p>
          <div className="mt-1.5 text-[11px] font-mono text-emerald-700 dark:text-emerald-400">
            {isPointEntered(activeHoverPointData.id) ? (
              <span className="flex items-center gap-1">
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 inline" /> Qiymatlar kiritilgan (Yashil)
              </span>
            ) : (
              <span className="flex items-center gap-1 text-slate-500 dark:text-slate-400">
                <CircleAlert className="w-3.5 h-3.5 text-slate-400 inline" /> Kiritish uchun ustiga bosing
              </span>
            )}
          </div>
        </div>
      )}

      {/* X, Y, Z Object Axis Sliders */}
      <div className="px-4 py-2 bg-slate-50/80 dark:bg-slate-950/50 border-t border-slate-200 dark:border-slate-800 grid grid-cols-1 sm:grid-cols-3 gap-2.5 sm:gap-4 items-center">
        <label className="flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-300">
          <span className="font-mono font-bold text-rose-600 dark:text-rose-400 w-8 shrink-0">X:</span>
          <input
            ref={sliderXRef}
            type="range"
            min={-180}
            max={180}
            defaultValue={0}
            onChange={(e) => handleAxisSliderChange('x', Number(e.target.value))}
            className="w-full h-1.5 accent-rose-600 cursor-pointer"
          />
          <span ref={labelXRef} className="font-mono text-[11px] w-10 text-right text-slate-500 dark:text-slate-400 shrink-0">
            0°
          </span>
        </label>

        <label className="flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-300">
          <span className="font-mono font-bold text-emerald-600 dark:text-emerald-400 w-8 shrink-0">Y:</span>
          <input
            ref={sliderYRef}
            type="range"
            min={-180}
            max={180}
            defaultValue={Math.round(THREE.MathUtils.radToDeg(INITIAL_EULER.y))}
            onChange={(e) => handleAxisSliderChange('y', Number(e.target.value))}
            className="w-full h-1.5 accent-emerald-600 cursor-pointer"
          />
          <span ref={labelYRef} className="font-mono text-[11px] w-10 text-right text-slate-500 dark:text-slate-400 shrink-0">
            {Math.round(THREE.MathUtils.radToDeg(INITIAL_EULER.y))}°
          </span>
        </label>

        <label className="flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-300">
          <span className="font-mono font-bold text-blue-600 dark:text-blue-400 w-8 shrink-0">Z:</span>
          <input
            ref={sliderZRef}
            type="range"
            min={-180}
            max={180}
            defaultValue={0}
            onChange={(e) => handleAxisSliderChange('z', Number(e.target.value))}
            className="w-full h-1.5 accent-blue-600 cursor-pointer"
          />
          <span ref={labelZRef} className="font-mono text-[11px] w-10 text-right text-slate-500 dark:text-slate-400 shrink-0">
            0°
          </span>
        </label>
      </div>

      {/* Bottom helper & 9-Points quick buttons */}
      <div className="p-3 bg-white dark:bg-slate-900 border-t border-slate-200 dark:border-slate-800 z-10 flex flex-wrap items-center justify-between gap-2 transition-colors">
        <div className="flex items-center space-x-2 text-xs text-slate-600 dark:text-slate-300">
          <span className="flex items-center gap-1">
            <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 inline-block" /> Yashil = Kiritilgan
          </span>
          <span className="flex items-center gap-1">
            <span className="w-2.5 h-2.5 rounded-full bg-slate-500 inline-block" /> Kulrang = Kiritilmagan
          </span>
          <span className="flex items-center gap-1">
            <span className="w-2.5 h-2.5 rounded-full bg-blue-600 inline-block" /> Ko'k = Tanlangan
          </span>
        </div>

        {/* Quick point select chips */}
        <div className="flex items-center gap-1 overflow-x-auto py-0.5 max-w-full">
          {pointsData.map((pt) => {
            const entered = isPointEntered(pt.id);
            const isSelected = selectedPointId === pt.id;
            return (
              <button
                key={pt.id}
                type="button"
                onClick={() => onSelectPoint(pt.id)}
                className={`px-2.5 py-1 rounded-md text-xs font-semibold font-mono transition-all cursor-pointer ${
                  isSelected
                    ? 'bg-blue-600 text-white ring-2 ring-blue-300 dark:ring-blue-700'
                    : entered
                    ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-700 hover:bg-emerald-100 dark:hover:bg-emerald-900/60'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700 hover:bg-slate-200 dark:hover:bg-slate-700 hover:text-slate-900 dark:hover:text-white'
                }`}
                title={`${pt.id}: ${pt.nameUz}`}
              >
                {pt.id}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
};
