// Shared unit geometries. All have their origin at the bottom-centre so a
// scale of (w, h, d) yields an element of that size standing on y = 0.
import * as THREE from 'three';

function iShape(flange = 0.14, web = 0.09) {
  // I-section in a unit square [-0.5,0.5] x [0,1]
  const s = new THREE.Shape();
  const hw = 0.5, wt = web / 2;
  s.moveTo(-hw, 0);
  s.lineTo(hw, 0);
  s.lineTo(hw, flange);
  s.lineTo(wt, flange);
  s.lineTo(wt, 1 - flange);
  s.lineTo(hw, 1 - flange);
  s.lineTo(hw, 1);
  s.lineTo(-hw, 1);
  s.lineTo(-hw, 1 - flange);
  s.lineTo(-wt, 1 - flange);
  s.lineTo(-wt, flange);
  s.lineTo(-hw, flange);
  s.closePath();
  return s;
}

export function createGeometries() {
  const G = {};
  G.box = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);

  // Column I-section: extruded along +Y, flanges parallel to X, depth along Z
  {
    const s = iShape();
    const g = new THREE.ExtrudeGeometry(s, { depth: 1, bevelEnabled: false });
    // shape: x in [-.5,.5], y in [0,1] (section depth). Extrude z in [0,1].
    g.translate(0, -0.5, 0); // centre section
    g.rotateX(-Math.PI / 2); // extrusion now along +Y, section y -> -z
    G.ibeamY = g;
  }
  // Beam I-section: extruded along X, section height along Y, width along Z
  {
    const s = iShape();
    const g = new THREE.ExtrudeGeometry(s, { depth: 1, bevelEnabled: false });
    g.rotateY(Math.PI / 2); // extrusion along +X, shape x -> -z
    g.translate(-0.5, 0, 0);
    G.ibeamX = g;
  }
  G.cyl = new THREE.CylinderGeometry(0.5, 0.5, 1, 8, 1, false).translate(0, 0.5, 0);
  G.cylHi = new THREE.CylinderGeometry(0.5, 0.5, 1, 16, 1, false).translate(0, 0.5, 0);

  // Wedge (ramp): length along X, rising from 0 at -X to 1 at +X
  {
    const s = new THREE.Shape();
    s.moveTo(-0.5, 0); s.lineTo(0.5, 0); s.lineTo(0.5, 1); s.closePath();
    const g = new THREE.ExtrudeGeometry(s, { depth: 1, bevelEnabled: false });
    g.translate(0, 0, -0.5);
    G.wedge = g;
  }
  for (const g of Object.values(G)) {
    g.computeBoundingSphere();
    g.computeBoundingBox();
  }
  return G;
}
