// Tri Culler: finds the triangles of a model that nobody can ever see, and takes them out.
// Pia Pandora, 2026. The same method as the Pandora Library's uploader (library/unseen.js, 7-10 Dec 2026), with two
// settings added for models that aren't Pandora models:
//   ground: true  = the model stands on the ground at its origin (y = 0) and is seen from above it (the Pandora rule):
//                   what rests on the ground or is buried in it can go.
//           false = no ground: the model can be seen from every side, below too.
//   backs:  'material' = a face's back is drawn when its material says double-sided (how most viewers and engines draw
//                   a glTF: Blender exports double-sided unless Backface Culling is ticked), so it is checked from both sides.
//           'never' = back faces are never drawn (like the Pandora game): only the front side counts. Removes more.
//
// How it works:
// 1. Pictures: the model is drawn from about 400 places round it, each triangle in its own colour; every colour that
//    shows up is a seen triangle. This only suggests.
// 2. Rays: every triangle the pictures missed is checked again, from 7 points on it in 256 directions over its visible
//    side(s). If a ray gets away from the model (and the ground) without hitting it, someone out there could see that
//    triangle, and it stays.
// 3. Reachable air: the space round the model is cut into small cells and the open air is flooded in from outside, so
//    a camera can also be inside a basket, a room with an open door, or under an overhang. A camera needs 20 cm of
//    room: cracks and slits narrower than that count as closed. A ray that passes through reachable air keeps its triangle.
//    Parts below the origin are NOT treated as buried (the user, 10 Dec): a model may stand on a slope that shows
//    them (that's why tree trunks are long). Only faces that point down at the ground from below it can go.
// 4. Every neighbour of a kept triangle (sharing an edge) stays too, so slivers along visible edges are safe.
// Rather keep a few hidden triangles than ever lose a visible one. Sizes are in metres (as Blender exports glTF).
// Objects whose name starts with col_ (invisible collision shapes in some engines) are left exactly as they are.
import * as THREE from 'three';
import { MeshBVH } from './lib/three-mesh-bvh.js';

const SIZE = 512;
export const CULL = { room: 0.2 };   // a camera's clearance (m)
const isCol = (o, root) => { for (let p = o; p && p !== root; p = p.parent) if ((p.name || '').toLowerCase().startsWith('col_')) return true; return false; };
const doubleSided = (m) => [].concat(m.material).some((x) => x && x.side === THREE.DoubleSide);

/** Finds the unseen triangles of a loaded model (root = the GLTFLoader scene, its origin at 0, 0, 0). */
export function findUnseen(renderer, root, { ground = true, backs = 'material' } = {}) {
    root.updateMatrixWorld(true);
    const meshes = [];
    root.traverse((o) => { if (o.isMesh && !o.isSkinnedMesh && !isCol(o, root)) meshes.push(o); });
    let T = 0; const starts = meshes.map((m) => { const s = T; T += triCount(m.geometry); return s; });
    if (!T) return null;

    // every triangle on its own, in world space, with its number (1, 2, 3...; 0 is the ground and the empty sky)
    const pos = new Float32Array(T * 9), id = new Float32Array(T * 3), two = new Uint8Array(T + 1), v = new THREE.Vector3(), box = new THREE.Box3();
    meshes.forEach((m, k) => {
        const g = m.geometry, P = g.attributes.position, I = g.index, n = triCount(g), ds = backs === 'material' && doubleSided(m);
        for (let t = 0; t < n; t++) {
            if (ds) two[starts[k] + t + 1] = 1;
            for (let c = 0; c < 3; c++) {
                const at = (starts[k] + t) * 3 + c;
                v.fromBufferAttribute(P, I ? I.getX(t * 3 + c) : t * 3 + c).applyMatrix4(m.matrixWorld); v.toArray(pos, at * 3); box.expandByPoint(v);
                id[at] = starts[k] + t + 1;
            }
        }
    });
    const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.BufferAttribute(pos, 3)); geo.setAttribute('tid', new THREE.BufferAttribute(id, 1));
    const mat = new THREE.ShaderMaterial({
        vertexShader: 'attribute float tid; varying float vId; void main() { vId = tid; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
        fragmentShader: 'varying float vId; void main() { float i = floor(vId + 0.5); gl_FragColor = vec4(mod(i, 256.0), mod(floor(i / 256.0), 256.0), floor(i / 65536.0), 255.0) / 255.0; }',
    });
    const scene = new THREE.Scene(); scene.add(new THREE.Mesh(geo, mat));
    // double-sided triangles: their backs drawn too (the same numbers, the corners in the other order)
    const backList = []; for (let t = 1; t <= T; t++) if (two[t]) backList.push(t);
    if (backList.length) {
        const bp = new Float32Array(backList.length * 9), bi = new Float32Array(backList.length * 3);
        backList.forEach((t, j) => { const o = (t - 1) * 9; for (const [c, src] of [[0, 0], [1, 2], [2, 1]]) { for (let a = 0; a < 3; a++) bp[j * 9 + c * 3 + a] = pos[o + src * 3 + a]; bi[j * 3 + c] = t; } });
        const bg = new THREE.BufferGeometry(); bg.setAttribute('position', new THREE.BufferAttribute(bp, 3)); bg.setAttribute('tid', new THREE.BufferAttribute(bi, 1));
        scene.add(new THREE.Mesh(bg, mat));
    }
    if (ground) { const gm = new THREE.Mesh(new THREE.PlaneGeometry(1e4, 1e4), new THREE.MeshBasicMaterial({ color: 0 })); gm.rotation.x = -Math.PI / 2; scene.add(gm); }

    const rt = new THREE.WebGLRenderTarget(SIZE, SIZE, { type: THREE.UnsignedByteType, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
    const c = box.getCenter(new THREE.Vector3()), R = Math.max(0.5, box.getSize(new THREE.Vector3()).length() / 2), look = new THREE.Vector3();
    const cam = new THREE.PerspectiveCamera(90, 1, Math.min(0.05, R / 50), Math.max(2000, R * 100)), px = new Uint8Array(SIZE * SIZE * 4), seen = new Uint8Array(T + 1);
    const oldTarget = renderer.getRenderTarget(), oldClear = renderer.getClearColor(new THREE.Color()), oldAlpha = renderer.getClearAlpha();
    renderer.setClearColor(0x000000, 1);
    const shot = (x, y, z, tx, ty, tz) => {
        cam.position.set(x, y, z); cam.up.set(0, 1, 0); if (Math.abs(x - tx) < 1e-6 && Math.abs(z - tz) < 1e-6) cam.up.set(0, 0, -1);
        cam.lookAt(look.set(tx, ty, tz)); cam.updateMatrixWorld();
        renderer.setRenderTarget(rt); renderer.clear(); renderer.render(scene, cam);
        renderer.readRenderTargetPixels(rt, 0, 0, SIZE, SIZE, px);
        for (let i = 0; i < px.length; i += 4) { const n = px[i] + px[i + 1] * 256 + px[i + 2] * 65536; if (n) seen[n] = 1; }
    };
    if (ground) {   // the Pandora way: round it at three distances and five heights above the ground, and from above
        for (const r of [R + 1, R + 6, R + 20]) for (const h of [0.3, 1.6, 4, 10, 2 * R + 5]) for (let a = 0; a < 24; a++) {
            const ang = (a + (h % 1)) / 24 * Math.PI * 2, x = c.x + Math.cos(ang) * r, z = c.z + Math.sin(ang) * r;
            shot(x, h, z, c.x, Math.min(Math.max(h, box.min.y), box.max.y) * 0.5 + c.y * 0.5, c.z);
        }
        for (let a = 0; a < 8; a++) { const ang = a / 8 * Math.PI * 2; shot(c.x + Math.cos(ang) * R * 0.5, box.max.y + R + 2, c.z + Math.sin(ang) * R * 0.5, c.x, c.y, c.z); }
        shot(c.x, box.max.y + R + 2, c.z, c.x, c.y, c.z);
    } else {        // no ground: from all round, below too (three spheres of 130 evenly spread places)
        for (const r of [R + 1, R + 6, R + 20]) for (let i = 0; i < 130; i++) {
            const y = 1 - (i + 0.5) / 130 * 2, s = Math.sqrt(1 - y * y), a = i * 2.39996323;
            shot(c.x + Math.cos(a) * s * r, c.y + y * r, c.z + Math.sin(a) * s * r, c.x, c.y, c.z);
        }
    }
    renderer.setRenderTarget(oldTarget); renderer.setClearColor(oldClear, oldAlpha);
    rt.dispose(); geo.dispose(); mat.dispose();

    let unseen = 0; for (let t = 1; t <= T; t++) if (!seen[t]) unseen++;
    return { meshes, starts, seen, two, total: T, unseen, pos, box, ground };
}

/** The air round the model in cells: 1 = a surface passes through, 2 = air reached from outside, 0 = sealed air. */
function airGrid(pos, T, box, ground) {
    const size = box.getSize(new THREE.Vector3()), vol = (size.x + 1) * (size.y + 1) * (size.z + 1);
    const h = Math.max(0.1, Math.cbrt(vol / 4e6));   // 10 cm, coarser past ~4 million cells
    const x0 = box.min.x - 2 * h, z0 = box.min.z - 2 * h, y0 = (ground ? Math.max(0, box.min.y) : box.min.y) - 2 * h;
    const nx = Math.ceil((box.max.x + 2 * h - x0) / h) + 1, ny = Math.ceil((box.max.y + 2 * h - y0) / h) + 1, nz = Math.ceil((box.max.z + 2 * h - z0) / h) + 1;
    const cell = new Uint8Array(nx * ny * nz), at = (i, j, k) => (k * ny + j) * nx + i;
    const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
    for (let t = 0; t < T; t++) {   // every surface: points on each triangle at most half a cell apart, each marking its cell
        a.fromArray(pos, t * 9); b.fromArray(pos, t * 9 + 3); c.fromArray(pos, t * 9 + 6);
        const n = Math.max(1, Math.ceil(Math.max(a.distanceTo(b), b.distanceTo(c), c.distanceTo(a)) / (h * 0.5)));
        for (let u = 0; u <= n; u++) for (let v = 0; v <= n - u; v++) {
            const w = n - u - v, x = (a.x * u + b.x * v + c.x * w) / n, y = (a.y * u + b.y * v + c.y * w) / n, z = (a.z * u + b.z * v + c.z * w) / n;
            const i = Math.floor((x - x0) / h), j = Math.floor((y - y0) / h), k = Math.floor((z - z0) / h);
            if (i >= 0 && j >= 0 && k >= 0 && i < nx && j < ny && k < nz) cell[at(i, j, k)] = 1;
        }
    }
    if (ground) { const yG = Math.floor((0 - y0) / h); for (let k = 0; k < nz; k++) for (let j = 0; j < Math.min(yG, ny); j++) for (let i = 0; i < nx; i++) cell[at(i, j, k)] = 1; }   // underground
    const room = Math.round(CULL.room / h);   // too tight for a camera: marked 3, the flood goes round it
    if (room > 0) {
        let front = []; for (let q = 0; q < cell.length; q++) if (cell[q] === 1) front.push(q);
        for (let step = 0; step < room; step++) { const next = [];
            for (const q of front) { const i = q % nx, j = Math.floor(q / nx) % ny, k = Math.floor(q / (nx * ny));
                for (const [di, dj, dk] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) { const a2 = i + di, b2 = j + dj, c2 = k + dk;
                    if (a2 < 0 || b2 < 0 || c2 < 0 || a2 >= nx || b2 >= ny || c2 >= nz) continue; const r = at(a2, b2, c2); if (!cell[r]) { cell[r] = 3; next.push(r); } } }
            front = next; }
    }
    const stack = [], push = (i, j, k) => { if (i < 0 || j < 0 || k < 0 || i >= nx || j >= ny || k >= nz) return; const q = at(i, j, k); if (cell[q]) return; cell[q] = 2; stack.push(q); };
    for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) { push(0, j, k); push(nx - 1, j, k); }
    for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) { push(i, ny - 1, k); if (!ground) push(i, 0, k); }
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) { push(i, j, 0); push(i, j, nz - 1); }
    while (stack.length) { const q = stack.pop(), i = q % nx, j = Math.floor(q / nx) % ny, k = Math.floor(q / (nx * ny)); push(i + 1, j, k); push(i - 1, j, k); push(i, j + 1, k); push(i, j - 1, k); push(i, j, k + 1); push(i, j, k - 1); }
    const reaches = (p, d, tEnd) => {   // does the ray from p along d pass through reachable air before distance tEnd?
        for (let t = h * 0.25; t < tEnd; t += h * 0.25) {
            const i = Math.floor((p.x + d.x * t - x0) / h), j = Math.floor((p.y + d.y * t - y0) / h), k = Math.floor((p.z + d.z * t - z0) / h);
            if (i < 0 || j < 0 || k < 0 || i >= nx || j >= ny || k >= nz) return false;
            if (cell[at(i, j, k)] === 2) return true;
        }
        return false;
    };
    return { reaches, h };
}

const DIRS = Array.from({ length: 256 }, (_, i) => { const y = 1 - (i + 0.5) / 256 * 2, r = Math.sqrt(1 - y * y), a = i * 2.39996323; return new THREE.Vector3(Math.cos(a) * r, y, Math.sin(a) * r); });
/** The ray check: keeps every triangle the pictures missed that can still be seen. onProgress(0..1). */
export async function refineUnseen(found, onProgress = () => {}) {
    const { seen, two, total: T, pos, box, ground } = found;
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    const bvh = new MeshBVH(g), ray = new THREE.Ray(), air = airGrid(pos, T, box, ground);
    const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), n = new THREE.Vector3(), p = new THREE.Vector3(), q = new THREE.Vector3(), s0 = new THREE.Vector3();
    const todo = []; for (let t = 1; t <= T; t++) if (!seen[t]) todo.push(t);
    let done = 0, last = performance.now();
    for (const t of todo) {
        const o = (t - 1) * 9; a.fromArray(pos, o); b.fromArray(pos, o + 3); c.fromArray(pos, o + 6);
        n.subVectors(b, a).cross(q.subVectors(c, a)); const area = n.length();
        if (area < 1e-12) { seen[t] = 1; continue; }   // a sliver with no area: kept
        n.divideScalar(area);
        const size = Math.sqrt(area), eps = Math.max(1e-4, size * 0.01), pts = [];
        p.copy(a).add(b).add(c).divideScalar(3); pts.push(p.clone());
        for (const v of [a, b, c]) pts.push(p.clone().lerp(v, 0.85));
        for (const [u, w] of [[a, b], [b, c], [c, a]]) pts.push(u.clone().add(w).multiplyScalar(0.5).lerp(p, 0.05));
        let out = false;
        for (const side of two[t] ? [1, -1] : [1]) {   // a double-sided triangle: its back side too
            for (const pt of pts) {
                s0.copy(pt).addScaledVector(n, eps * side);
                for (const d of DIRS) {
                    if (d.dot(n) * side <= 0.02) continue;   // only the side being checked
                    ray.set(s0, d); const hit = bvh.raycastFirst(ray, THREE.DoubleSide);
                    const tGround = ground && d.y < 0 ? -s0.y / d.y : Infinity;
                    if (air.reaches(s0, d, Math.min(hit ? hit.distance : Infinity, tGround, 1e3))) { out = true; break; }
                    // with the ground: a ray going down counts if it reaches the ground with a little room above it on the way
                    if (ground && d.y < 0) { if (tGround > 0.05 && (!hit || hit.distance > tGround)) { out = true; break; } continue; }
                    if (!hit) { out = true; break; }
                }
                if (out) break;
            }
            if (out) break;
        }
        if (out) seen[t] = 1;
        if (++done % 200 === 0 && performance.now() - last > 120) { onProgress(done / todo.length); await new Promise((r) => setTimeout(r, 0)); last = performance.now(); }
    }
    // neighbours of kept triangles stay too (triangles sharing an edge; corners at the same place count as one)
    const key = new Map(), vid = (i) => { const k = `${Math.round(pos[i * 3] * 1e4)},${Math.round(pos[i * 3 + 1] * 1e4)},${Math.round(pos[i * 3 + 2] * 1e4)}`; if (!key.has(k)) key.set(k, key.size); return key.get(k); };
    const edges = new Map(), ek = (x, y) => (x < y ? x * 4194304 + y : y * 4194304 + x);
    for (let t = 1; t <= T; t++) { const v = [vid((t - 1) * 3), vid((t - 1) * 3 + 1), vid((t - 1) * 3 + 2)]; for (const [x, y] of [[v[0], v[1]], [v[1], v[2]], [v[2], v[0]]]) { const k = ek(x, y); if (!edges.has(k)) edges.set(k, []); edges.get(k).push(t); } }
    const grow = []; for (const list of edges.values()) if (list.some((t) => seen[t])) for (const t of list) if (!seen[t]) grow.push(t);
    for (const t of grow) seen[t] = 1;
    let unseen = 0; for (let t = 1; t <= T; t++) if (!seen[t]) unseen++;
    found.unseen = unseen; onProgress(1); g.dispose(); return found;
}

/** Takes the unseen triangles out of the model's meshes (unused corners dropped too). Returns the removed triangles'
 *  corners in the model's space (for the red view). Meshes left with nothing are taken out of the model. */
export function removeUnseen(found) {
    const { meshes, starts, seen, pos } = found, removed = [];
    meshes.forEach((m, k) => {
        const g = m.geometry, n = triCount(g), keep = [];
        for (let t = 0; t < n; t++) {
            if (seen[starts[k] + t + 1]) { for (let c = 0; c < 3; c++) keep.push(g.index ? g.index.getX(t * 3 + c) : t * 3 + c); }
            else for (let c = 0; c < 9; c++) removed.push(pos[(starts[k] + t) * 9 + c]);
        }
        if (keep.length === n * 3) return;
        if (!keep.length) { m.parent?.remove(m); return; }
        m.geometry = compact(g, keep);
    });
    return new Float32Array(removed);
}

/** Models that bend with a skeleton or blend shapes (characters) are left alone. */
export const canClean = (root) => { let ok = true; root.traverse((o) => { if (o.isSkinnedMesh || (o.geometry && Object.keys(o.geometry.morphAttributes).length)) ok = false; }); return ok; };

export const triCount = (g) => (g.index ? g.index.count : g.attributes.position.count) / 3;

function compact(g, keep) {   // a new geometry with only the corners the kept triangles use
    const map = new Map(), order = [];
    const index = keep.map((i) => { if (!map.has(i)) { map.set(i, order.length); order.push(i); } return map.get(i); });
    const out = new THREE.BufferGeometry();
    for (const [name, a] of Object.entries(g.attributes)) {
        const arr = new (a.isInterleavedBufferAttribute ? a.data.array.constructor : a.array.constructor)(order.length * a.itemSize);
        order.forEach((src, dst) => { for (let j = 0; j < a.itemSize; j++) arr[dst * a.itemSize + j] = a.getComponent(src, j); });
        out.setAttribute(name, new THREE.BufferAttribute(arr, a.itemSize, a.normalized));
    }
    out.setIndex(order.length > 65535 ? new THREE.Uint32BufferAttribute(index, 1) : new THREE.Uint16BufferAttribute(index, 1));
    out.name = g.name; return out;
}
