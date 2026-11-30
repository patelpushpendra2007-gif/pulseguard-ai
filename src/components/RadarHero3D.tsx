export default function RadarHero3D() {
  return (
    <div
      className="radar-hero"
      role="img"
      aria-label="Isometric emergency response radar with active responder nodes"
    >
      <div className="radar-status">
        <span className="radar-status-dot" />
        MESH NETWORK <span className="text-emerald-300">ONLINE</span>
      </div>

      <div className="radar-scene" aria-hidden="true">
        <div className="radar-plane">
          <div className="radar-grid" />
          <span className="radar-ring radar-ring-one" />
          <span className="radar-ring radar-ring-two" />
          <span className="radar-ring radar-ring-three" />
          <span className="radar-sweep" />
          <span className="radar-center" />
        </div>
        <span className="radar-node radar-node-one"><i /></span>
        <span className="radar-node radar-node-two"><i /></span>
        <span className="radar-node radar-node-three"><i /></span>
        <span className="radar-node radar-node-four"><i /></span>
        <span className="radar-route radar-route-one" />
        <span className="radar-route radar-route-two" />
      </div>

      <div className="radar-caption">
        <span>LIVE RESPONSE MESH</span>
        <span className="font-mono text-cyan-300">4 NODES · 2 KM RADIUS</span>
      </div>
    </div>
  );
}
