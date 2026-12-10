// Tri Culler (10 Dec 2026, Pia Pandora): the Pandora Library's photo studio and its unseen-triangle culling, on their own.
// Drop a .glb: it stands in a seamless studio sized to it, the culling runs (unseen.js), the removed triangles show in red
// (R hides them, to look for holes), and the culled model downloads as <name>-culled.glb. Nothing leaves the page.
import * as THREE from 'three';
import { GLTFLoader } from './lib/GLTFLoader.js';
import { GLTFExporter } from './lib/GLTFExporter.js';
import { findUnseen, refineUnseen, removeUnseen, canClean, triCount } from './unseen.js';

const $ = (id) => document.getElementById(id);
const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2)); renderer.setSize(innerWidth, innerHeight);
renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
document.body.prepend(renderer.domElement);
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(45, innerWidth / innerHeight, 0.01, 5000);
scene.add(new THREE.HemisphereLight('#ffffff', '#c7dcd0', 1.15));   // the Pandora game's lights
const side = new THREE.DirectionalLight('#c7dcd0', 0.7); side.position.set(1, 0.25, -0.15); scene.add(side);
const sun = new THREE.DirectionalLight('#ffffff', 2.4); sun.castShadow = true; sun.shadow.mapSize.set(2048, 2048); sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.02;
scene.add(sun, sun.target);

// ---- the studio, sized to each model (k = 1 for a model about 8 m across, like the library's) ----
// The backdrop: a dome flattened at the bottom, no corners: a flat floor that curves up into a wall and on into a round
// top (the library's photo studio, 7 Dec). Unlit, with a gentle shade low down so the floor reads.
const DOME = { R: 40, R0: 12, H: 12, TOP: 45 };
const domeReach = (y) => { const { R, R0, H, TOP } = DOME; if (y >= H) return R * Math.sqrt(Math.max(0, 1 - ((y - H) / TOP) ** 2)); return R0 + (R - R0) * Math.sqrt(Math.max(0, 1 - (1 - y / H) ** 2)); };
const BACKDROPS = { light: '#dfe7ee', dark: '#2f343c' };
const dome = (() => {
    const { R, R0, H, TOP } = DOME, prof = [new THREE.Vector2(0, 0)];
    for (let k = 0; k <= 16; k++) { const a = k / 16 * Math.PI / 2; prof.push(new THREE.Vector2(R0 + (R - R0) * Math.sin(a), H - H * Math.cos(a))); }
    for (let k = 1; k <= 32; k++) { const a = k / 32 * Math.PI / 2; prof.push(new THREE.Vector2(R * Math.cos(a), H + TOP * Math.sin(a))); }
    const g = new THREE.LatheGeometry(prof, 128), P = g.attributes.position, shade = new Float32Array(P.count * 3);
    for (let i = 0; i < P.count; i++) shade.fill(0.92 + 0.08 * Math.min(1, P.getY(i) / H), i * 3, i * 3 + 3);
    g.setAttribute('color', new THREE.BufferAttribute(shade, 3));
    const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide, color: BACKDROPS.light })); scene.add(m); return m;
})();
// the floor's shadow: a plane that only shows shadows, just above the dome's floor
const catcher = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.ShadowMaterial({ opacity: 0.22 })); catcher.rotation.x = -Math.PI / 2; catcher.position.y = 0.002; catcher.receiveShadow = true; scene.add(catcher);
// the podium: round, white sides, a soft grey top lighter in the middle (the library's "grey" podium)
const podium = (() => {
    const g = new THREE.CylinderGeometry(1, 1, 1, 96, 1), P = g.attributes.position, C = new Float32Array(P.count * 3), c = new THREE.Color(), a = new THREE.Color('#e9eef2'), b = new THREE.Color('#c9d2d9'), w = new THREE.Color('#f7f7f5');
    for (let i = 0; i < P.count; i++) { if (P.getY(i) > 0.49 && Math.hypot(P.getX(i), P.getZ(i)) < 0.999) c.copy(a); else if (P.getY(i) > 0.49) c.copy(b); else c.copy(w); C.set([c.r, c.g, c.b], i * 3); }
    g.setAttribute('color', new THREE.BufferAttribute(C, 3)); g.translate(0, 0.5, 0);
    const m = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9 })); m.receiveShadow = true; m.castShadow = true; scene.add(m); return m;
})();

const view = { k: 1, podH: 0, podOn: true, aim: new THREE.Vector3(), top: 0, el: 0.18, dist: 10, lift: 0, spin: 0, drag: null, ui: true, bg: 'light' };
let shown = null, red = null, model = null;   // shown: the model in the studio; model: everything known about the current file

function fitStudio(box) {
    const size = box.getSize(new THREE.Vector3()), R = Math.max(0.15, size.length() / 2);
    view.k = Math.max(0.03, R / 4); const k = view.k;
    dome.scale.setScalar(k); catcher.scale.setScalar(DOME.R * 2 * k);
    const foot = Math.max(Math.abs(box.min.x), Math.abs(box.max.x), Math.abs(box.min.z), Math.abs(box.max.z));
    view.podR = Math.max(foot * 1.18, 0.9 * k); view.podH = 0.55 * Math.min(k, view.podR / 3.75 * 1.4);
    podium.scale.set(view.podR, view.podH, view.podR);
    const s = Math.max(R * 1.6, 1); sun.position.set(-0.35, 0.62, 0.7).multiplyScalar(s * 3); sun.target.position.set(0, 0, 0);
    Object.assign(sun.shadow.camera, { left: -s, right: s, top: s, bottom: -s, near: 0.01, far: s * 8 }); sun.shadow.camera.updateProjectionMatrix();
    camera.near = Math.max(0.005, R / 200); camera.far = DOME.R * k * 6; camera.updateProjectionMatrix();
}
function placeModel() {
    if (!shown) return; const y = view.podOn ? view.podH : 0; podium.visible = view.podOn;
    shown.position.y = y; red && (red.position.y = y);
    const box = new THREE.Box3(); shown.traverse((o) => { if (o.isMesh && o.visible) box.expandByObject(o); });
    box.getCenter(view.aim); view.top = box.max.y;
}

// ---- the camera: drag turns the model and tilts the view, the wheel zooms, E / Q move the point it looks at ----
const held = new Set(); addEventListener('keydown', (e) => held.add(e.code)); addEventListener('keyup', (e) => held.delete(e.code)); addEventListener('blur', () => held.clear());
function frame(dt) {
    if (!shown) { camera.position.set(0, 3, 12); camera.lookAt(0, 1.5, 0); return; }
    if (view.spin) { shown.rotation.y += dt * view.spin; red && (red.rotation.y = shown.rotation.y); }
    const k = view.k, lift = (held.has('KeyE') ? 1 : 0) - (held.has('KeyQ') ? 1 : 0);
    view.lift = Math.max(0.05 * k - view.aim.y, Math.min(view.top - view.aim.y, view.lift + lift * dt * Math.max(0.5 * k, view.dist * 0.4)));
    const y = view.aim.y + view.lift;
    let cy = 0, back = 0;
    for (let i = 0; i < 3; i++) {   // never outside the dome, never under the floor
        cy = Math.max(0.05 * k, Math.min(50 * k, y + Math.sin(view.el) * view.dist)); back = Math.cos(view.el) * view.dist;
        const room = domeReach(cy / k) * k - 1.5 * k; if (back > room && Math.cos(view.el) > 0.05) view.dist = Math.max(0.3 * k, room / Math.cos(view.el)); else break;
    }
    back = Math.cos(view.el) * view.dist;
    if (view.podOn && Math.abs(back) < view.podR + 0.1 * k) cy = Math.max(cy, view.podH + 0.08 * k);
    camera.position.set(view.aim.x, cy, view.aim.z + back); camera.lookAt(view.aim.x, y, view.aim.z);
}
const cv = renderer.domElement;
cv.addEventListener('pointerdown', (e) => { if (e.button === 0 && shown) { view.drag = [e.clientX, e.clientY]; cv.setPointerCapture(e.pointerId); } });
cv.addEventListener('pointermove', (e) => {
    if (!view.drag) return; const [x0, y0] = view.drag; view.drag = [e.clientX, e.clientY];
    shown.rotation.y += (e.clientX - x0) * 0.008; red && (red.rotation.y = shown.rotation.y);
    view.el = Math.max(-0.1, Math.min(1.45, view.el + (e.clientY - y0) * 0.006));
});
cv.addEventListener('pointerup', () => { view.drag = null; });
cv.addEventListener('wheel', (e) => { if (!shown) return; e.preventDefault(); view.dist = Math.max(0.3 * view.k, Math.min(32 * view.k, view.dist * Math.exp(e.deltaY * 0.001))); }, { passive: false });
cv.addEventListener('contextmenu', (e) => e.preventDefault());
cv.addEventListener('mousedown', (e) => {   // right mouse: hide / show the buttons and the panel, for clean framing
    if (e.button !== 2 || !shown) return; view.ui = !view.ui;
    $('bar').style.display = view.ui ? 'flex' : 'none'; $('panel').style.display = view.ui ? 'block' : 'none'; $('credit').style.display = view.ui ? '' : 'none'; });

let noteT = 0; function say(t, s = 3) { $('note').textContent = t; $('note').style.opacity = 1; noteT = s; }

// ---- buttons and keys ----
const SPINS = [0, 0.5, 1.4], next = (list, v) => list[(list.indexOf(v) + 1) % list.length];
function buttons() {
    $('spinBtn').textContent = 'Turntable: ' + ['off', 'slow', 'fast'][SPINS.indexOf(view.spin)];
    $('podBtn').textContent = 'Podium: ' + (view.podOn ? 'on' : 'off');
    $('bgBtn').textContent = 'Backdrop: ' + view.bg;
    $('redBtn').textContent = 'Red: ' + (red ? (red.visible ? 'shown' : 'hidden') : 'none') + ' (R)'; $('redBtn').disabled = !red;
}
$('spinBtn').onclick = () => { view.spin = next(SPINS, view.spin); buttons(); };
$('podBtn').onclick = () => { view.podOn = !view.podOn; placeModel(); buttons(); };
$('bgBtn').onclick = () => { view.bg = view.bg === 'light' ? 'dark' : 'light'; dome.material.color.set(BACKDROPS[view.bg]); document.body.classList.toggle('dark', view.bg === 'dark'); buttons(); };
function toggleRed() { if (!red) return; red.visible = !red.visible; buttons(); say(red.visible ? 'Removed triangles shown in red' : 'Red hidden: look for holes'); }
$('redBtn').onclick = toggleRed;
$('shotBtn').onclick = () => picture();
$('newBtn').onclick = () => $('file').click();
addEventListener('keydown', (e) => {
    if (e.repeat || e.target.tagName === 'INPUT') return;
    if (e.code === 'KeyR') toggleRed();
    if (e.code === 'Enter' && shown) picture();
});
function picture() {   // twice the screen's size, straight after drawing it (the canvas is still full then)
    const pr = renderer.getPixelRatio(); renderer.setPixelRatio(pr * 2); renderer.setSize(innerWidth, innerHeight); renderer.render(scene, camera);
    const name = baseName() + (red ? (red.visible ? '-culled-red' : '-culled') : '') + '.png';
    renderer.domElement.toBlob((blob) => saveBlob(blob, name));
    renderer.setPixelRatio(pr); renderer.setSize(innerWidth, innerHeight); say('Picture saved: ' + name);
}
function saveBlob(blob, name) { const a = document.createElement('a'), url = URL.createObjectURL(blob); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 10000); }
const baseName = () => (model?.file || 'model.glb').replace(/(-culled)?\.glb$/i, '');

// ---- settings: the same two on the start card and on the panel ----
const opts = () => ({ ground: $('optGround').checked, backs: $('optBacks').checked ? 'never' : 'material' });
for (const [a, b] of [['optGround', 'optGround2'], ['optBacks', 'optBacks2']]) {
    $(a).onchange = () => { $(b).checked = $(a).checked; };
    $(b).onchange = () => { $(a).checked = $(b).checked; $('rerun').style.display = model?.bytes && !model.busy ? '' : 'none'; };
}
$('rerun').onclick = () => { $('rerun').style.display = 'none'; if (model?.bytes) cull(); };

// ---- a file in ----
const drop = $('drop');
drop.onclick = () => $('file').click();
$('file').onchange = () => { const f = $('file').files[0]; $('file').value = ''; if (f) take(f); };
addEventListener('dragover', (e) => { e.preventDefault(); document.body.classList.add('over'); });
addEventListener('dragleave', (e) => { if (!e.relatedTarget) document.body.classList.remove('over'); });
addEventListener('drop', (e) => { e.preventDefault(); document.body.classList.remove('over'); const f = e.dataTransfer.files[0]; if (f) take(f); });

const mb = (n) => (n / 1048576).toFixed(n < 1048576 ? 3 : 2) + ' MB', int = (n) => n.toLocaleString('en'), m = (v) => (Math.abs(v) < 0.005 ? '0' : v.toFixed(2)) + ' m';
async function take(f) {
    if (model?.busy) { say('Still working on the last one: a moment'); return; }
    if (!/\.glb$/i.test(f.name)) { say('Tri Culler reads .glb files (glTF binary): export from Blender as glTF Binary', 5); return; }
    const bytes = new Uint8Array(await f.arrayBuffer());
    model = { file: f.name, bytes, busy: false };
    $('start').style.display = 'none'; $('bar').style.display = 'flex'; $('panel').style.display = 'block'; view.ui = true;
    $('pName').textContent = f.name; $('barName').textContent = f.name.replace(/\.glb$/i, '');
    $('optGround2').checked = $('optGround').checked; $('optBacks2').checked = $('optBacks').checked;
    let gltf;
    try { gltf = await parse(bytes); } catch (e) { fail(e); return; }
    // what the file holds, before culling
    const box = new THREE.Box3(); let tris = 0, parts = 0; const mats = new Set();
    gltf.scene.updateMatrixWorld(true);
    gltf.scene.traverse((o) => { if (o.isMesh) { parts++; tris += triCount(o.geometry); [].concat(o.material).forEach((x) => x && mats.add(x)); box.expandByObject(o); } });
    if (box.isEmpty()) { fail(new Error('There are no meshes in this file.')); return; }
    Object.assign(model, { tris, parts, mats: mats.size, box: box.clone(), anims: gltf.animations.length, doubleSided: [...mats].filter((x) => x.side === THREE.DoubleSide).length });
    fitStudio(box); show(gltf.scene, null);
    view.el = 0.18; view.lift = 0; view.spin = 0; view.dist = Math.max(0.6 * view.k, Math.max(...box.getSize(new THREE.Vector3()).toArray()) * 1.8);
    stats(); buttons();
    if (!canClean(gltf.scene)) { state('This model bends with a skeleton or blend shapes (a character): it is left as it is.'); return; }
    await cull();
}
const parse = (bytes) => new GLTFLoader().parseAsync(bytes.slice().buffer, '').catch((e) => {
    throw /draco|meshopt|KHR_draco|EXT_meshopt/i.test(e.message) ? new Error('This file is compressed (Draco or meshopt). Export it again without compression.') : e; });
function fail(e) { console.warn(e); state('Could not read it: ' + e.message); $('progress').style.display = 'none'; if (model) model.busy = false; }
function state(t) { $('state').textContent = t; }
function show(root, removed) {
    const turn = shown ? shown.rotation.y : 0;
    if (shown) { scene.remove(shown); } if (red) { scene.remove(red); red.geometry.dispose(); red = null; }
    shown = root; shown.rotation.y = turn; const backs = opts().backs;
    root.traverse((o) => { if (o.isMesh) { o.castShadow = o.receiveShadow = true; if (backs === 'never') [].concat(o.material).forEach((x) => { if (x) x.side = THREE.FrontSide; }); if ((o.name || '').toLowerCase().startsWith('col_')) o.visible = false; } });
    scene.add(root);
    if (removed?.length) {   // the removed triangles in red, drawn over everything (as in the library)
        const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(removed, 3));
        red = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: '#e83b3b', side: THREE.DoubleSide, transparent: true, opacity: 0.85, depthWrite: false, depthFunc: THREE.AlwaysDepth }));
        red.renderOrder = 2; red.rotation.y = turn; scene.add(red);
    }
    placeModel(); buttons();
}

// ---- the culling ----
async function cull() {
    const o = opts(); model.busy = true; model.result = null; $('dl').disabled = true; $('dl').textContent = 'Download the culled GLB'; $('dlName').textContent = ''; $('rerun').style.display = 'none';
    $('progress').style.display = 'block'; const bar = $('progress').firstElementChild; bar.style.width = '2%';
    state('Looking at it from about 400 places…'); await new Promise((r) => setTimeout(r, 30));
    const t0 = performance.now();
    try {
        const gltf = await parse(model.bytes);
        const found = findUnseen(renderer, gltf.scene, o);
        if (!found) throw new Error('There are no triangles to check.');
        bar.style.width = '10%';
        if (found.unseen) await refineUnseen(found, (f) => { bar.style.width = (10 + 88 * f).toFixed(0) + '%'; state('Checking each hidden-looking triangle with rays… ' + Math.round(f * 100) + '%'); });
        const removed = found.unseen ? removeUnseen(found) : new Float32Array(0);
        const out = found.unseen ? new Uint8Array(await new GLTFExporter().parseAsync(gltf.scene, { binary: true, onlyVisible: false, animations: gltf.animations })) : null;
        model.result = { checked: found.total, removed: found.unseen, bytes: out, secs: (performance.now() - t0) / 1000, opts: o };
        bar.style.width = '100%';
        show(gltf.scene, removed);   // after the export: showing changes nothing in the file
        state(found.unseen ? 'Done. Red: what was taken out. R hides the red, to look for holes.' : 'Nothing to take out: every triangle can be seen.');
        $('dl').disabled = !out; $('dl').textContent = out ? 'Download the culled GLB' : 'Nothing to download'; $('dlName').textContent = out ? baseName() + '-culled.glb · ' + mb(out.length) : '';
    } catch (e) { fail(e); }
    model.busy = false; setTimeout(() => { $('progress').style.display = 'none'; }, 600); stats();
}
$('dl').onclick = () => { const r = model?.result; if (r?.bytes) saveBlob(new Blob([r.bytes], { type: 'model/gltf-binary' }), baseName() + '-culled.glb'); };

function stats() {
    const s = model, r = s.result, size = s.box.getSize(new THREE.Vector3()), feet = s.box.min.y;
    $('pSub').textContent = `${int(s.parts)} part${s.parts === 1 ? '' : 's'} · ${int(s.mats)} material${s.mats === 1 ? '' : 's'}${s.anims ? ' · ' + s.anims + ' animation' + (s.anims === 1 ? '' : 's') : ''}`;
    const rows = [];
    if (r) {
        const pc = r.checked ? (100 * r.removed / r.checked) : 0;
        rows.push(['Removed', `<span class="red">${int(r.removed)}</span> of ${int(r.checked)} (${pc.toFixed(1)}%)`, true]);
        rows.push(['Triangles', `${int(s.tris)} → ${int(s.tris - r.removed)}`]);
        rows.push(['File', r.bytes ? `${mb(s.bytes.length)} → ${mb(r.bytes.length)}` : mb(s.bytes.length)]);
    } else rows.push(['Triangles', int(s.tris), true], ['File', mb(s.bytes.length)]);
    rows.push(['Size', `${m(size.x)} wide · ${m(size.y)} tall · ${m(size.z)} deep`]);
    rows.push(['Lowest point', feet < -0.005 ? `${m(feet)} (below its origin)` : feet > 0.005 ? `+${m(feet)} (floats above its origin)` : 'at its origin']);
    rows.push(['Double-sided', s.doubleSided ? `${s.doubleSided} of ${s.mats} materials` : 'none']);
    if (r) rows.push(['Settings', `${r.opts.ground ? 'on the ground' : 'seen from all sides'} · ${r.opts.backs === 'never' ? 'backs never drawn' : 'backs as each material says'}`], ['Time', r.secs.toFixed(1) + ' s']);
    $('stats').innerHTML = rows.map(([a, b, big]) => `<tr><td>${a}</td><td${big ? ' class="big"' : ''}>${b}</td></tr>`).join('');
}

// ---- the loop ----
addEventListener('resize', () => { camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix(); renderer.setSize(innerWidth, innerHeight); });
let last = performance.now();
renderer.setAnimationLoop(() => {
    const now = performance.now(), dt = Math.min((now - last) / 1000, 0.05); last = now;
    frame(dt); if (noteT > 0 && (noteT -= dt) <= 0) $('note').style.opacity = 0;
    renderer.render(scene, camera);
});
window.triCuller = { model: () => model, red: () => red, view, renderer, scene };   // for tests
