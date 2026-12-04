// New York City geography: the five boroughs only, from approximate real
// coastlines (lat/lon, see geo.js) at real scale. 1 world unit = 1 metre.
// +x = east, -z = north. Everything that is not a borough is open water.
import * as THREE from 'three';

export const WATER_Y = -3;
export const RIVERBED_Y = -15;
const BANK_DEPTH = 22;

import { ll, worldToLL, LAND_POLYS, isLand as geoIsLand } from './geo.js';
export { ll, worldToLL };

// Legacy helper (Manhattan-axis frame used by earlier code/tests)
const th = THREE.MathUtils.degToRad(25);
export function uvToWorld(u, v) {
  u -= 10500;
  return [u * Math.sin(th) + v * Math.cos(th), -(u * Math.cos(th) - v * Math.sin(th))];
}

// Pre-placed real bridges (centre, compass bearing from first to second
// borough, length). Endpoints are pushed onto land at startup.
export const REAL_BRIDGES = [
  { name: 'Brooklyn Bridge', lat: 40.7061, lon: -73.9969, bearing: 135, L: 1100, style: 'suspension', mainFrac: 0.46, deck: 41, lanes: 4, mat: 'concrete' },
  { name: 'Manhattan Bridge', lat: 40.7075, lon: -73.9905, bearing: 156, L: 1250, style: 'suspension', mainFrac: 0.38, deck: 41, lanes: 4, mat: 'steel' },
  { name: 'Williamsburg Bridge', lat: 40.7134, lon: -73.9723, bearing: 111, L: 1100, style: 'suspension', mainFrac: 0.45, deck: 41, lanes: 4, mat: 'steel' },
  { name: 'Queensboro Bridge', lat: 40.7566, lon: -73.9545, bearing: 118, L: 1900, style: 'girder', spacing: 120, deck: 40, lanes: 4, mat: 'steel' },
  { name: 'George Washington Bridge', lat: 40.8517, lon: -73.9527, bearing: 282, L: 1500, style: 'suspension', mainFrac: 0.7, deck: 65, lanes: 4, mat: 'steel' },
  { name: 'Verrazzano-Narrows Bridge', lat: 40.6066, lon: -74.0447, bearing: 254, L: 2150, style: 'suspension', mainFrac: 0.6, deck: 70, lanes: 4, mat: 'steel' },
  { name: 'Bronx-Whitestone Bridge', lat: 40.8005, lon: -73.8288, bearing: 182, L: 1150, style: 'suspension', mainFrac: 0.61, deck: 46, lanes: 4, mat: 'steel' },
  { name: 'Throgs Neck Bridge', lat: 40.7995, lon: -73.7925, bearing: 172, L: 1100, style: 'suspension', mainFrac: 0.5, deck: 45, lanes: 4, mat: 'steel' },
  { name: 'Marine Parkway Bridge', lat: 40.582, lon: -73.8915, bearing: 0, L: 600, style: 'girder', spacing: 80, deck: 17, lanes: 4, mat: 'steel' },
  { name: 'Cross Bay Bridge', lat: 40.62, lon: -73.818, bearing: 182, L: 6200, style: 'girder', spacing: 70, deck: 9, lanes: 4, mat: 'concrete' },
  { name: 'Macombs Dam Bridge', lat: 40.8282, lon: -73.9325, bearing: 75, L: 380, style: 'girder', spacing: 60, deck: 8, lanes: 2, mat: 'steel' },
  { name: 'Third Avenue Bridge', lat: 40.806, lon: -73.929, bearing: 60, L: 320, style: 'girder', spacing: 60, deck: 8, lanes: 2, mat: 'steel' },
  { name: 'Broadway Bridge', lat: 40.8758, lon: -73.9098, bearing: 45, L: 280, style: 'girder', spacing: 60, deck: 8, lanes: 2, mat: 'steel' },
];

export class Terrain {
  constructor(scene, mats) {
    this.group = new THREE.Group();
    scene.add(this.group);
    this.polys = LAND_POLYS;

    for (const p of this.polys) {
      const shape = new THREE.Shape(p.pts.map(([x, z]) => new THREE.Vector2(x, -z)));
      const g = new THREE.ExtrudeGeometry(shape, { depth: BANK_DEPTH, bevelEnabled: false, curveSegments: 1 });
      g.rotateX(-Math.PI / 2);
      g.translate(0, -BANK_DEPTH, 0);
      const m = new THREE.Mesh(g, [mats.terrain, mats.bank]);
      m.receiveShadow = true;
      m.matrixAutoUpdate = false;
      m.updateMatrix();
      m.name = p.name;
      this.group.add(m);
    }

    const E = 170000;
    const wg = new THREE.PlaneGeometry(2 * E, 2 * E, 1, 1);
    wg.rotateX(-Math.PI / 2);
    const rep = (2 * E) / 36;
    mats.water.normalMap.repeat.set(rep, rep);
    this.waterMesh = new THREE.Mesh(wg, mats.water);
    this.waterMesh.position.y = WATER_Y;
    this.waterMesh.receiveShadow = true;
    this.group.add(this.waterMesh);
  }

  isLand(x, z) {
    return geoIsLand(x, z);
  }

  surfaceY(x, z) {
    return this.isLand(x, z) ? 0 : WATER_Y;
  }

  update(dt) {
    const nm = this.waterMesh.material.normalMap;
    nm.offset.x += dt * 0.006;
    nm.offset.y += dt * 0.011;
  }
}

export const MAP_CENTER = ll(40.688, -73.93);

export const LOCATIONS = [
  { borough: 'Manhattan', name: 'Battery', lat: 40.704, lon: -74.013 },
  { borough: 'Manhattan', name: 'Midtown', lat: 40.7549, lon: -73.984 },
  { borough: 'Manhattan', name: 'Central Park', lat: 40.7812, lon: -73.9665 },
  { borough: 'Manhattan', name: 'Harlem', lat: 40.8116, lon: -73.9465 },
  { borough: 'Manhattan', name: 'Inwood', lat: 40.8677, lon: -73.9212 },
  { borough: 'Brooklyn', name: 'DUMBO', lat: 40.7, lon: -73.987 },
  { borough: 'Brooklyn', name: 'Williamsburg', lat: 40.7081, lon: -73.9571 },
  { borough: 'Brooklyn', name: 'Prospect Park', lat: 40.6602, lon: -73.969 },
  { borough: 'Brooklyn', name: 'Coney Island', lat: 40.5775, lon: -73.9707 },
  { borough: 'Queens', name: 'Long Island City', lat: 40.7447, lon: -73.948 },
  { borough: 'Queens', name: 'Astoria', lat: 40.7644, lon: -73.9235 },
  { borough: 'Queens', name: 'Flushing', lat: 40.7575, lon: -73.8331 },
  { borough: 'Queens', name: 'Jamaica / JFK', lat: 40.66, lon: -73.79 },
  { borough: 'Queens', name: 'Rockaway Beach', lat: 40.583, lon: -73.815 },
  { borough: 'The Bronx', name: 'South Bronx', lat: 40.8196, lon: -73.9162 },
  { borough: 'The Bronx', name: 'Fordham', lat: 40.8615, lon: -73.89 },
  { borough: 'The Bronx', name: 'Pelham Bay', lat: 40.8570, lon: -73.81 },
  { borough: 'Staten Island', name: 'St. George', lat: 40.638, lon: -74.085 },
  { borough: 'Staten Island', name: 'Great Kills', lat: 40.5540, lon: -74.151 },
  { borough: 'Staten Island', name: 'Tottenville', lat: 40.512, lon: -74.24 },
];
