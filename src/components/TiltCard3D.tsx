'use client';

import { useRef, type PointerEvent, type ReactNode } from 'react';

interface TiltCard3DProps {
  children: ReactNode;
}

export default function TiltCard3D({ children }: TiltCard3DProps) {
  const shellRef = useRef<HTMLDivElement>(null);
  const faceRef = useRef<HTMLDivElement>(null);

  function handlePointerMove(event: PointerEvent<HTMLDivElement>) {
    if (event.pointerType !== 'mouse' || !shellRef.current || !faceRef.current) return;

    const bounds = shellRef.current.getBoundingClientRect();
    const x = (event.clientX - bounds.left) / bounds.width;
    const y = (event.clientY - bounds.top) / bounds.height;
    const rotateX = (0.5 - y) * 8;
    const rotateY = (x - 0.5) * 8;

    shellRef.current.style.setProperty('--glow-x', `${x * 100}%`);
    shellRef.current.style.setProperty('--glow-y', `${y * 100}%`);
    faceRef.current.style.transform = `rotateX(${rotateX}deg) rotateY(${rotateY}deg) translateZ(8px)`;
  }

  function handlePointerLeave() {
    if (faceRef.current) faceRef.current.style.transform = '';
  }

  return (
    <div
      ref={shellRef}
      className="tilt-card-shell"
      onPointerMove={handlePointerMove}
      onPointerLeave={handlePointerLeave}
    >
      <div ref={faceRef} className="tilt-card-face">
        {children}
      </div>
    </div>
  );
}
