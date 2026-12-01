// 特效系統：GPU 緊湊粒子 + 光源池 + 共用幾何體池 + 零 GC 技能特效
import * as THREE from 'three';

const MAX_P = 2500;
const POOL_LIGHTS = 3;
const rand = (a, b) => a + Math.random() * (b - a);
// 讓粒子大小約等於世界座標單位（fov 45°）
const pointScale = () => window.innerHeight * 1.2 * Math.min(window.devicePixelRatio, 1.75);

const markShared = geo => { geo.userData.shared = true; return geo; };

export class Effects {
  constructor(scene) {
    this.scene = scene;
    this.items = [];
    this.time = 0;
    this._initParticles();
    this._initLightPool();
    this._initSharedGeos();
    this._digitTex = ['0', '1'].map(d => this._textTexture(d, '#00ff9c'));
    this._qTex = this._textTexture('?', '#ff4fd8');
    this._leafTex = this._textTexture('❦', '#9be15d');
    this._whipTex = ['閃', '電', '五', '連', '鞭'].map(ch => this._textTexture(ch, '#ffe14d'));
    this._trumpTex = ['$', '稅', 'WIN'].map(ch => this._textTexture(ch, '#ff9d2e'));
    this._liuTex = ['真情', '專情', '用心', '負責', '天罰'].map(ch => this._textTexture(ch, '#ff3864'));
    this._guoTex = ['護駕', '資工', '博士', '忠誠'].map(ch => this._textTexture(ch, '#00e5ff'));
  }

  // ------------------------------------------------------------ 光源池（消除動態增刪 PointLight 觸發 Shader 重編譯卡頓）
  _initLightPool() {
    this._lights = [];
    for (let i = 0; i < POOL_LIGHTS; i++) {
      const light = new THREE.PointLight(0xffffff, 0, 8, 2);
      light.position.set(0, -10, 0);
      this.scene.add(light);
      this._lights.push({ light, t: 0, dur: 0, baseIntensity: 0, active: false });
    }
  }

  _updateLights(dt) {
    for (let i = 0; i < this._lights.length; i++) {
      const slot = this._lights[i];
      if (!slot.active) continue;
      slot.t += dt;
      const k = slot.t / slot.dur;
      if (k >= 1) {
        slot.active = false;
        slot.light.intensity = 0;
      } else {
        const inv = 1 - k;
        slot.light.intensity = slot.baseIntensity * inv * inv;
      }
    }
  }

  // ------------------------------------------------------------ 共用幾何體池（大幅降低 GPU 緩衝建立與 GC）
  _initSharedGeos() {
    this._ringCache = new Map();
    this._geo = {
      cyl8: markShared(new THREE.CylinderGeometry(1, 1, 1, 8, 1, true)),
      cyl12: markShared(new THREE.CylinderGeometry(1, 1, 1, 12, 1, true)),
      thunderCore: markShared(new THREE.CylinderGeometry(0.045, 0.075, 6.5, 8, 1, true)),
      thunderAura: markShared(new THREE.CylinderGeometry(0.18, 0.32, 6.5, 10, 1, true)),
      sphere: markShared(new THREE.SphereGeometry(1, 20, 12)),
      domeWire: markShared(new THREE.SphereGeometry(1, 14, 8, 0, Math.PI * 2, 0, Math.PI / 2)),
      domeShell: markShared(new THREE.SphereGeometry(0.99, 20, 10, 0, Math.PI * 2, 0, Math.PI / 2)),
      disk: markShared(new THREE.RingGeometry(0.45, 1.3, 64, 1)),
      torus: markShared(new THREE.TorusGeometry(0.55, 0.015, 6, 32)),
      pillar: markShared(new THREE.CylinderGeometry(0.4, 0.45, 2, 16, 1, true)),
      brick: markShared(new THREE.BoxGeometry(0.88, 0.55, 0.08)),
      tickSmall: markShared(new THREE.BoxGeometry(0.05, 0.02, 0.18)),
      tickLarge: markShared(new THREE.BoxGeometry(0.05, 0.02, 0.35)),
      clockHand: markShared(new THREE.BoxGeometry(1.2, 0.02, 0.05)),
      warpGrid: markShared(new THREE.PlaneGeometry(6, 6, 24, 24)),
    };
  }

  _ringGeo(thick) {
    const key = Math.round(thick * 100);
    let g = this._ringCache.get(key);
    if (!g) {
      g = markShared(new THREE.RingGeometry(Math.max(0.02, 1 - thick), 1, 48));
      this._ringCache.set(key, g);
    }
    return g;
  }

  /** 啟動時預編譯所有特效 Shader，避免首次施放任何技能卡頓 */
  warmup(renderer, camera) {
    const tmp = new THREE.Group();
    const mAcc = accretionMaterial(1);
    const mPil = pillarMaterial('#ffffff');
    const mWarp = timeWarpMaterial('#b388ff');
    const mGlow = this.glowMat('#ffffff', 0.5, 2);
    const mWire = new THREE.MeshBasicMaterial({ color: 0xffffff, wireframe: true, transparent: true, opacity: 0.5, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false });
    const mSpr = new THREE.SpriteMaterial({ map: this._digitTex[0], transparent: true, blending: THREE.AdditiveBlending, depthWrite: false });
    const mLine = new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.5, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false });

    const meshes = [
      new THREE.Mesh(this._geo.disk, mAcc),
      new THREE.Mesh(this._geo.pillar, mPil),
      new THREE.Mesh(this._geo.warpGrid, mWarp),
      new THREE.Mesh(this._geo.sphere, mGlow),
      new THREE.Mesh(this._geo.domeWire, mWire),
      new THREE.Sprite(mSpr),
      new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 1, 0)]), mLine),
    ];
    for (const o of meshes) { o.frustumCulled = false; tmp.add(o); }
    tmp.position.set(0, -100, 0);
    this.scene.add(tmp);

    // 暫時讓粒子與光源池也納入編譯
    this.points.geometry.setDrawRange(0, 1);
    renderer.compile(this.scene, camera);
    this.points.geometry.setDrawRange(0, 0);

    this.scene.remove(tmp);
    disposeDeep(tmp);
  }

  // ------------------------------------------------------------ 粒子（緊湊陣列 + swap-remove + 僅上傳活躍區間）
  _initParticles() {
    const g = new THREE.BufferGeometry();
    this.pPos = new Float32Array(MAX_P * 3);
    this.pCol = new Float32Array(MAX_P * 3);
    this.pSize = new Float32Array(MAX_P);
    this.pAlpha = new Float32Array(MAX_P);
    this.pVel = new Float32Array(MAX_P * 3);
    this.pLife = new Float32Array(MAX_P);
    this.pMax = new Float32Array(MAX_P);
    this.pGrav = new Float32Array(MAX_P);
    this.pDrag = new Float32Array(MAX_P);
    this.pSize0 = new Float32Array(MAX_P);
    this.pAttr = new Float32Array(MAX_P * 4); // 吸引點 xyz + 強度
    this.pCount = 0;
    this._pWasActive = false;

    this.aPos = new THREE.BufferAttribute(this.pPos, 3).setUsage(THREE.DynamicDrawUsage);
    this.aCol = new THREE.BufferAttribute(this.pCol, 3).setUsage(THREE.DynamicDrawUsage);
    this.aSize = new THREE.BufferAttribute(this.pSize, 1).setUsage(THREE.DynamicDrawUsage);
    this.aAlpha = new THREE.BufferAttribute(this.pAlpha, 1).setUsage(THREE.DynamicDrawUsage);
    g.setAttribute('position', this.aPos);
    g.setAttribute('pcolor', this.aCol);
    g.setAttribute('psize', this.aSize);
    g.setAttribute('palpha', this.aAlpha);
    g.setDrawRange(0, 0);

    const m = new THREE.ShaderMaterial({
      uniforms: { uScale: { value: pointScale() } },
      vertexShader: `
        attribute vec3 pcolor; attribute float psize; attribute float palpha;
        varying vec3 vC; varying float vA; uniform float uScale;
        void main(){
          vC = pcolor; vA = palpha;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = psize * uScale / -mv.z;
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: `
        varying vec3 vC; varying float vA;
        void main(){
          float d = length(gl_PointCoord - 0.5);
          float a = smoothstep(0.5, 0.0, d);
          a = a * a * vA;
          if (a < 0.003) discard;
          gl_FragColor = vec4(vC * a, a);
        }`,
      blending: THREE.AdditiveBlending, depthWrite: false, transparent: true,
    });
    this.points = new THREE.Points(g, m);
    this.points.frustumCulled = false;
    this.points.renderOrder = 10;
    this.scene.add(this.points);
    this._tmpCol = new THREE.Color();
    this._tmpMix = new THREE.Color();
  }

  /** 發射一顆粒子 */
  emit(p) {
    let i;
    if (this.pCount < MAX_P) {
      i = this.pCount++;
    } else {
      // 滿載時覆蓋一顆最舊區域粒子，不配置新記憶體
      i = (Math.random() * MAX_P) | 0;
    }
    const i3 = i * 3, i4 = i * 4;
    this.pPos[i3] = p.x; this.pPos[i3 + 1] = p.y; this.pPos[i3 + 2] = p.z;
    this.pVel[i3] = p.vx || 0; this.pVel[i3 + 1] = p.vy || 0; this.pVel[i3 + 2] = p.vz || 0;
    const c = p.color, k = p.intensity ?? 2.5;
    this.pCol[i3] = c.r * k; this.pCol[i3 + 1] = c.g * k; this.pCol[i3 + 2] = c.b * k;
    this.pLife[i] = this.pMax[i] = p.life ?? 1;
    this.pGrav[i] = p.gravity ?? 0;
    this.pDrag[i] = p.drag ?? 1.5;
    this.pSize0[i] = p.size ?? 0.12;
    this.pSize[i] = this.pSize0[i];
    this.pAlpha[i] = 1;
    if (p.attract) {
      this.pAttr[i4] = p.attract.x; this.pAttr[i4 + 1] = p.attract.y;
      this.pAttr[i4 + 2] = p.attract.z; this.pAttr[i4 + 3] = p.attractK ?? 8;
    } else {
      this.pAttr[i4 + 3] = 0;
    }
  }

  burst(pos, color, n = 45, o = {}) {
    const col = this._tmpCol.set(color);
    const hasMix = !!o.mix;
    const mixCol = hasMix ? this._tmpMix.set(o.mix) : null;
    const cOut = { r: col.r, g: col.g, b: col.b };
    const minCos = o.minCos ?? -0.2;
    const speedMin = o.speedMin ?? 1.5;
    const speedMax = o.speed ?? 5;
    const up = o.up ?? 1;
    const maxLife = o.life ?? 1.1;
    const maxSize = o.size ?? 0.18;
    const gravity = o.gravity ?? -6;
    const drag = o.drag ?? 2;

    for (let k = 0; k < n; k++) {
      const th = Math.random() * Math.PI * 2;
      const cosP = rand(minCos, 1);
      const sinP = Math.sqrt(Math.max(0, 1 - cosP * cosP));
      const s = rand(speedMin, speedMax);
      if (hasMix) {
        const m = Math.random();
        cOut.r = col.r + (mixCol.r - col.r) * m;
        cOut.g = col.g + (mixCol.g - col.g) * m;
        cOut.b = col.b + (mixCol.b - col.b) * m;
      }
      this.emit({
        x: pos.x, y: pos.y + 0.1, z: pos.z,
        vx: sinP * Math.cos(th) * s, vy: cosP * s * up, vz: sinP * Math.sin(th) * s,
        color: cOut,
        life: rand(0.4, maxLife), size: rand(0.06, maxSize), gravity, drag,
        intensity: o.intensity,
      });
    }
  }

  _updateParticles(dt) {
    if (this.pCount === 0) {
      if (this._pWasActive) {
        this.points.geometry.setDrawRange(0, 0);
        this._pWasActive = false;
      }
      return;
    }
    this._pWasActive = true;

    const P = this.pPos, V = this.pVel, C = this.pCol, A = this.pAttr;
    const L = this.pLife, M = this.pMax, G = this.pGrav, D = this.pDrag;
    const S0 = this.pSize0, S = this.pSize, AL = this.pAlpha;

    let i = 0;
    while (i < this.pCount) {
      L[i] -= dt;
      if (L[i] <= 0) {
        // O(1) swap-with-last 移除死亡粒子
        const last = --this.pCount;
        if (i < last) {
          const i3 = i * 3, l3 = last * 3;
          const i4 = i * 4, l4 = last * 4;
          P[i3] = P[l3]; P[i3 + 1] = P[l3 + 1]; P[i3 + 2] = P[l3 + 2];
          V[i3] = V[l3]; V[i3 + 1] = V[l3 + 1]; V[i3 + 2] = V[l3 + 2];
          C[i3] = C[l3]; C[i3 + 1] = C[l3 + 1]; C[i3 + 2] = C[l3 + 2];
          A[i4] = A[l4]; A[i4 + 1] = A[l4 + 1]; A[i4 + 2] = A[l4 + 2]; A[i4 + 3] = A[l4 + 3];
          L[i] = L[last]; M[i] = M[last]; G[i] = G[last]; D[i] = D[last];
          S0[i] = S0[last]; S[i] = S[last]; AL[i] = AL[last];
        }
        continue;
      }

      const j = i * 3, j4 = i * 4, k = A[j4 + 3];
      if (k > 0) {
        const dx = A[j4] - P[j], dy = A[j4 + 1] - P[j + 1], dz = A[j4 + 2] - P[j + 2];
        const d = Math.hypot(dx, dy, dz) + 0.05;
        const invD = k * dt / d;
        V[j] += (dx + dz * 0.9) * invD;
        V[j + 1] += dy * invD;
        V[j + 2] += (dz - dx * 0.9) * invD;
        if (d < 0.08) { L[i] = 0; continue; }
      }
      const drag = Math.exp(-D[i] * dt);
      V[j] *= drag; V[j + 1] = V[j + 1] * drag + G[i] * dt; V[j + 2] *= drag;
      P[j] += V[j] * dt; P[j + 1] += V[j + 1] * dt; P[j + 2] += V[j + 2] * dt;
      if (P[j + 1] < 0.02 && G[i] < 0) { P[j + 1] = 0.02; V[j + 1] *= -0.35; }
      const t = L[i] / M[i];
      AL[i] = t > 0.45 ? 1 : t * 2.2;
      S[i] = S0[i] * (0.4 + 0.6 * t);
      i++;
    }

    const cnt = this.pCount;
    this.points.geometry.setDrawRange(0, cnt);
    if (cnt > 0) {
      this._markAttrRange(this.aPos, cnt * 3);
      this._markAttrRange(this.aCol, cnt * 3);
      this._markAttrRange(this.aSize, cnt);
      this._markAttrRange(this.aAlpha, cnt);
    }
  }

  _markAttrRange(attr, count) {
    if (attr.clearUpdateRanges) {
      attr.clearUpdateRanges();
      attr.addUpdateRange(0, count);
    }
    attr.needsUpdate = true;
  }

  // ------------------------------------------------------------ 通用
  add(obj, update) { if (obj) this.scene.add(obj); this.items.push({ obj, update, t: 0 }); }

  update(dt) {
    this.time += dt;
    this._updateParticles(dt);
    this._updateLights(dt);
    for (let k = this.items.length - 1; k >= 0; k--) {
      const it = this.items[k];
      it.t += dt;
      if (it.update(it.t, dt) === false) {
        if (it.obj) { this.scene.remove(it.obj); disposeDeep(it.obj); }
        this.items.splice(k, 1);
      }
    }
  }

  onResize() { this.points.material.uniforms.uScale.value = pointScale(); }

  _textTexture(txt, color) {
    const c = document.createElement('canvas'); c.width = c.height = 128;
    const x = c.getContext('2d');
    const fs = txt.length >= 3 ? 42 : txt.length === 2 ? 54 : 92;
    x.font = `900 ${fs}px "Noto Serif TC", "Microsoft JhengHei", Consolas, sans-serif`;
    x.textAlign = 'center'; x.textBaseline = 'middle';
    x.shadowColor = color; x.shadowBlur = 16; x.fillStyle = color; x.fillText(txt, 64, 66);
    x.shadowBlur = 0; x.fillStyle = '#ffffff'; x.globalAlpha = 0.65; x.fillText(txt, 64, 66);
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    t.userData.shared = true;
    return t;
  }

  glowMat(color, opacity = 1, k = 3) {
    return new THREE.MeshBasicMaterial({
      color: new THREE.Color(color).multiplyScalar(k), transparent: true, opacity,
      blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, toneMapped: false,
    });
  }

  // ------------------------------------------------------------ 基礎特效
  shockwave(pos, color, maxR = 2.2, dur = 0.7, y = 0.03, thick = 0.12) {
    const m = new THREE.Mesh(this._ringGeo(thick), this.glowMat(color, 1, 2.5));
    m.rotation.x = -Math.PI / 2; m.position.set(pos.x, y, pos.z); m.scale.setScalar(0.01);
    this.add(m, t => {
      const k = t / dur; if (k >= 1) return false;
      const e = 1 - Math.pow(1 - k, 3);
      m.scale.setScalar(0.05 + e * maxR); m.material.opacity = (1 - k) ** 1.5;
    });
  }

  /** 從常駐光源池借用光源，完全避免動態增刪 PointLight 造成的 Shader 重新編譯卡頓 */
  flash(pos, color, intensity = 30, dur = 0.5, dist = 6) {
    let pick = this._lights[0];
    for (let i = 0; i < this._lights.length; i++) {
      const s = this._lights[i];
      if (!s.active) { pick = s; break; }
      if (s.light.intensity < pick.light.intensity) pick = s;
    }
    pick.active = true;
    pick.t = 0;
    pick.dur = Math.max(0.05, dur);
    pick.baseIntensity = intensity;
    pick.light.color.set(color);
    pick.light.distance = dist;
    pick.light.position.set(pos.x, pos.y + 0.8, pos.z);
    pick.light.intensity = intensity;
  }

  /** 一般落子衝擊 */
  impact(pos, color, big = false) {
    this.shockwave(pos, color, big ? 3.2 : 1.6, big ? 0.9 : 0.55);
    if (big) this.shockwave(pos, '#ffffff', 2.0, 0.5, 0.04, 0.05);
    this.burst(pos, color, big ? 90 : 35, { speed: big ? 5.6 : 3.5, size: big ? 0.21 : 0.14, minCos: 0.1, mix: '#ffffff' });
    this.flash(pos, color, big ? 55 : 18, big ? 0.65 : 0.35);
  }

  /** 翻轉時的小火花 */
  sparkle(pos, color, n = 10) {
    this.burst(pos, color, n, { speed: 2.2, size: 0.1, life: 0.65, gravity: -3, minCos: 0.3 });
  }

  /** 輕量級動態折線電弧（零 GC：僅更新 10 個頂點座標） */
  _jitterArc(a, b, color, dur = 0.3, ampScale = 0.22, lift = 0.28) {
    const N = 10;
    const posArr = new Float32Array(N * 3);
    const geo = new THREE.BufferGeometry();
    const attr = new THREE.BufferAttribute(posArr, 3).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('position', attr);
    const mat = new THREE.LineBasicMaterial({
      color: new THREE.Color(color).multiplyScalar(3.5),
      transparent: true, opacity: 1, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false,
    });
    const line = new THREE.Line(geo, mat);

    const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
    const len = Math.hypot(dx, dy, dz) || 1;
    let sx = -dz, sz = dx;
    const sl = Math.hypot(sx, sz);
    const isVert = sl < 1e-4;
    if (isVert) { sx = 1; sz = 0; }
    else { sx /= sl; sz /= sl; }

    const fill = () => {
      for (let i = 0; i < N; i++) {
        const u = i / (N - 1);
        let px = a.x + dx * u, py = a.y + dy * u, pz = a.z + dz * u;
        if (i > 0 && i < N - 1) {
          const sinU = Math.sin(u * Math.PI);
          const amp = ampScale * Math.min(len, 4) * sinU;
          if (isVert) {
            px += (Math.random() * 2 - 1) * amp;
            pz += (Math.random() * 2 - 1) * amp;
          } else {
            const off = (Math.random() * 2 - 1) * amp;
            px += sx * off;
            pz += sz * off;
            py += (Math.random() * 2 - 1) * amp * 0.55 + sinU * lift;
          }
        }
        const i3 = i * 3;
        posArr[i3] = px; posArr[i3 + 1] = py; posArr[i3 + 2] = pz;
      }
      attr.needsUpdate = true;
    };
    fill();

    let acc = 0;
    this.add(line, (t, dt) => {
      if (t >= dur) return false;
      acc += dt;
      if (acc >= 0.045) { acc = 0; fill(); }
      mat.opacity = (1 - t / dur) * (0.65 + Math.random() * 0.35);
    });
  }

  // ------------------------------------------------------------ 科學家與角色技能特效

  /** 牛頓：向內收縮的引力環 + 被吸入的粒子 */
  gravityWell(pos, color, dur = 0.9) {
    const ringGeo = this._ringGeo(0.1);
    for (let r = 0; r < 4; r++) {
      const m = new THREE.Mesh(ringGeo, this.glowMat(color, 0, 2.2));
      m.rotation.x = -Math.PI / 2; m.position.set(pos.x, 0.04 + r * 0.002, pos.z);
      const delay = r * 0.15;
      this.add(m, t => {
        const k = (t - delay) / (dur - 0.3); if (k >= 1) return false; if (k < 0) return;
        m.scale.setScalar(2.6 * (1 - k) + 0.1); m.material.opacity = Math.sin(k * Math.PI);
      });
    }
    const col = new THREE.Color(color), target = { x: pos.x, y: 0.2, z: pos.z };
    for (let k = 0; k < 85; k++) {
      const a = Math.random() * Math.PI * 2, r = rand(1.5, 3);
      this.emit({ x: pos.x + Math.cos(a) * r, y: rand(0.1, 0.8), z: pos.z + Math.sin(a) * r, color: col, life: 1.15, size: rand(0.06, 0.14), drag: 1.2, attract: target, attractK: 14 });
    }
    this.flash(pos, color, 25, dur);
  }

  /** 愛因斯坦：時空扭曲（純 GPU Vertex Shader 扭曲網格 + 共用幾何旋轉時鐘環） */
  timeWarp(pos, color, dur = 1.2) {
    const gridMat = timeWarpMaterial(color);
    const grid = new THREE.Mesh(this._geo.warpGrid, gridMat);
    grid.rotation.x = -Math.PI / 2;
    grid.position.set(pos.x, 0.05, pos.z);
    this.add(grid, t => {
      const k = t / dur; if (k >= 1) return false;
      gridMat.uniforms.uTime.value = t;
      gridMat.uniforms.uProgress.value = k;
      gridMat.uniforms.uOpacity.value = Math.sin(k * Math.PI) * 0.55;
      grid.rotation.z = t * 0.8;
    });

    // 時鐘刻度環（共用幾何體與僅 2 個材質）
    const ring = new THREE.Group();
    const tickMat = this.glowMat(color, 1, 3);
    const handMat = this.glowMat('#ffffff', 1, 3);
    for (let i = 0; i < 12; i++) {
      const tick = new THREE.Mesh(i % 3 ? this._geo.tickSmall : this._geo.tickLarge, tickMat);
      const a = (i / 12) * Math.PI * 2;
      tick.position.set(Math.cos(a) * 1.4, 0, Math.sin(a) * 1.4);
      tick.rotation.y = -a + Math.PI / 2;
      ring.add(tick);
    }
    const hand = new THREE.Mesh(this._geo.clockHand, handMat);
    hand.position.x = 0.6;
    const handG = new THREE.Group();
    handG.add(hand);
    ring.add(handG);
    ring.position.set(pos.x, 0.9, pos.z);
    this.add(ring, t => {
      const k = t / dur; if (k >= 1) return false;
      ring.rotation.y = -t * 1.5; handG.rotation.y = t * 12;
      const s = Math.sin(k * Math.PI); ring.scale.setScalar(0.6 + s * 0.6);
      tickMat.opacity = s;
      handMat.opacity = s;
    });
    this.burst(pos, color, 65, { speed: 4, gravity: 0, drag: 1, life: 1.3, mix: '#ffffff', minCos: -1 });
    this.flash(pos, color, 40, dur);
  }

  /** 居禮：放射性脈衝 + 綠色光束（無 setTimeout 幀同步） */
  radiation(pos, color, targets, dur = 1.0) {
    const sph = new THREE.Mesh(this._geo.sphere, this.glowMat(color, 0.6, 2));
    sph.position.set(pos.x, 0.2, pos.z);
    this.add(sph, t => {
      const k = t / dur; if (k >= 1) return false;
      sph.scale.setScalar(0.2 + k * 2.6); sph.material.opacity = 0.5 * (1 - k);
    });
    let waveIdx = 0;
    this.add(null, t => {
      while (waveIdx < 3 && t >= waveIdx * 0.16) {
        this.shockwave(pos, color, 2.6, 0.6);
        waveIdx++;
      }
      return waveIdx < 3;
    });
    const col = new THREE.Color(color);
    for (let k = 0; k < 100; k++) {
      const a = Math.random() * Math.PI * 2, s = rand(0.5, 2.5);
      this.emit({ x: pos.x, y: 0.2, z: pos.z, vx: Math.cos(a) * s, vy: rand(0.2, 2.5), vz: Math.sin(a) * s, color: col, life: rand(0.8, 1.5), size: rand(0.05, 0.13), gravity: 0.3, drag: 0.8 });
    }
    for (const tp of targets) this.beam(new THREE.Vector3(pos.x, 0.25, pos.z), new THREE.Vector3(tp.x, 0.25, tp.z), color, 0.7, 0.05);
    this.flash(pos, color, 45, dur);
  }

  /** 光束（全面共用單位圓柱幾何體） */
  beam(a, b, color, dur = 0.6, radius = 0.06) {
    const len = a.distanceTo(b);
    if (len < 0.001) return;
    const g = new THREE.Group();
    const core = new THREE.Mesh(this._geo.cyl8, this.glowMat('#ffffff', 1, 3));
    const glow = new THREE.Mesh(this._geo.cyl12, this.glowMat(color, 0.8, 3));
    core.scale.set(radius * 0.4, len, radius * 0.4);
    glow.scale.set(radius, len, radius);
    g.add(core, glow);
    g.position.copy(a).lerp(b, 0.5);
    g.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize());
    this.add(g, t => {
      const k = t / dur; if (k >= 1) return false;
      const o = k < 0.15 ? k / 0.15 : 1 - (k - 0.15) / 0.85;
      core.material.opacity = o; glow.material.opacity = o * 0.8;
      const pulse = 1 + Math.sin(t * 60) * 0.28;
      g.scale.set(pulse, 1, pulse);
    });
  }

  /** 特斯拉：鋸齒閃電（極輕量預建低面數核心 + 動態折線電弧 + 光源池） */
  lightning(a, b, color, dur = 0.45) {
    const g = new THREE.Group();
    const coreMat = this.glowMat('#ffffff', 1, 4);
    const glowMat = this.glowMat(color, 0.72, 3.8);
    const dir = b.clone().sub(a), len = dir.length();
    const side = new THREE.Vector3(-dir.z, 0, dir.x).normalize();

    const pts = [], n = 7;
    for (let i = 0; i <= n; i++) {
      const u = i / n;
      const p = a.clone().lerp(b, u);
      if (i > 0 && i < n) {
        const amp = 0.16 * len * Math.sin(u * Math.PI) * 0.38;
        p.addScaledVector(side, rand(-amp, amp));
        p.y += rand(-amp, amp) * 0.5 + Math.sin(u * Math.PI) * 0.35;
      }
      pts.push(p);
    }
    const curve = new THREE.CatmullRomCurve3(pts);
    const core = new THREE.Mesh(new THREE.TubeGeometry(curve, 14, 0.025, 4), coreMat);
    const glow = new THREE.Mesh(new THREE.TubeGeometry(curve, 14, 0.075, 4), glowMat);
    g.add(core, glow);

    this.add(g, t => {
      if (t >= dur) return false;
      const o = 1 - t / dur;
      coreMat.opacity = o * (0.7 + Math.random() * 0.3);
      glowMat.opacity = 0.72 * o * (0.55 + Math.random() * 0.45);
    });
    // 疊加兩條極輕量零 GC 顫動電弧線營造狂暴閃爍感
    this._jitterArc(a, b, '#ffffff', dur, 0.22, 0.36);
    this._jitterArc(a, b, color, dur, 0.3, 0.42);
    this.flash(b, color, 28, dur);
    this.burst(b, color, 24, { speed: 3.5, size: 0.12, mix: '#ffffff' });
  }

  /** 法拉第：電磁籠（共用穹頂幾何體） */
  cage(pos, color, radius = 1.7, dur = 1.3) {
    const dome = new THREE.Mesh(this._geo.domeWire,
      new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(2.5), wireframe: true, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false }));
    const shell = new THREE.Mesh(this._geo.domeShell, this.glowMat(color, 0, 1));
    const g = new THREE.Group(); g.add(dome, shell); g.position.set(pos.x, 0.02, pos.z);
    this.add(g, t => {
      const k = t / dur; if (k >= 1) return false;
      const e = Math.min(1, k * 4);
      g.scale.set(radius, radius * e, radius); g.rotation.y = t * 0.8;
      const o = k < 0.7 ? 1 : 1 - (k - 0.7) / 0.3;
      dome.material.opacity = o * 0.9; shell.material.opacity = o * 0.12 * (1 + Math.sin(t * 30) * 0.3);
    });
    this.shockwave(pos, color, radius * 1.3, 0.6);
    const col = new THREE.Color(color);
    for (let k = 0; k < 55; k++) {
      const a = Math.random() * Math.PI * 2, ph = Math.random() * Math.PI / 2;
      this.emit({ x: pos.x + Math.cos(a) * Math.cos(ph) * radius, y: Math.sin(ph) * radius, z: pos.z + Math.sin(a) * Math.cos(ph) * radius, color: col, life: rand(0.5, 1.15), size: rand(0.05, 0.12), drag: 3 });
    }
    this.flash(pos, color, 38, dur);
  }

  /** 霍金：黑洞生成（共用幾何體 + 預熱吸積盤 Shader） */
  blackHole(pos, dur = 1.6) {
    const g = new THREE.Group(); g.position.set(pos.x, 0.5, pos.z);
    const core = new THREE.Mesh(this._geo.sphere, new THREE.MeshBasicMaterial({ color: 0x000000 }));
    core.scale.setScalar(0.35);
    const halo = new THREE.Mesh(this._geo.sphere, this.glowMat('#ff8a3d', 0.35, 2));
    halo.scale.setScalar(0.42);
    const disk = new THREE.Mesh(this._geo.disk, accretionMaterial());
    disk.rotation.x = -Math.PI / 2 + 0.25;
    g.add(halo, core, disk);
    g.scale.setScalar(0.01);
    this.add(g, t => {
      const k = t / dur; if (k >= 1) return false;
      const s = k < 0.2 ? k / 0.2 : k > 0.8 ? 1 - (k - 0.8) / 0.2 : 1;
      g.scale.setScalar(Math.max(0.01, s * (1 + Math.sin(t * 20) * 0.03)));
      disk.material.uniforms.uTime.value = t;
      g.position.y = 0.5 - (k > 0.8 ? (k - 0.8) * 2 : 0);
    });
    const target = { x: pos.x, y: 0.5, z: pos.z };
    const c1 = new THREE.Color('#ff6a3d'), c2 = new THREE.Color('#ffd27a');
    for (let k = 0; k < 150; k++) {
      const a = Math.random() * Math.PI * 2, r = rand(1.2, 3.5);
      this.emit({ x: pos.x + Math.cos(a) * r, y: rand(0.05, 1.2), z: pos.z + Math.sin(a) * r, color: Math.random() < 0.5 ? c1 : c2, life: rand(1, 1.55), size: rand(0.05, 0.14), drag: 0.6, attract: target, attractK: 10 });
    }
    this.shockwave(pos, '#ff6a3d', 3, 1.0);
    this.flash(pos, '#ff6a3d', 45, dur);
  }

  /** 圖靈：上升的 0/1 數字雨 + 綠色掃描環（控制 Draw Call 數量 + 共用幾何） */
  binary(pos, dur = 1.2, count = 20) {
    for (let k = 0; k < count; k++) {
      const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: this._digitTex[k % 2], transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, color: new THREE.Color(2, 2, 2) }));
      const a = Math.random() * Math.PI * 2, r = rand(0.1, 1.2), delay = Math.random() * 0.45, speed = rand(0.85, 2.0);
      sp.position.set(pos.x + Math.cos(a) * r, 0.1, pos.z + Math.sin(a) * r); sp.scale.setScalar(0.32);
      sp.material.opacity = 0;
      this.add(sp, t => {
        const k2 = (t - delay) / dur; if (k2 >= 1) return false; if (k2 < 0) return;
        sp.position.y = 0.1 + k2 * speed * 1.5; sp.material.opacity = Math.sin(k2 * Math.PI);
        if (Math.random() < 0.08) sp.material.map = this._digitTex[Math.random() < 0.5 ? 0 : 1];
      });
    }
    for (let r = 0; r < 3; r++) {
      const ring = new THREE.Mesh(this._geo.torus, this.glowMat('#00ff9c', 1, 3));
      ring.rotation.x = Math.PI / 2; ring.position.set(pos.x, 0, pos.z);
      const delay = r * 0.25;
      this.add(ring, t => {
        const k = (t - delay) / 0.8; if (k >= 1) return false; if (k < 0) { ring.visible = false; return; }
        ring.visible = true; ring.position.y = 0.05 + k * 1.2; ring.material.opacity = 1 - k;
      });
    }
    this.flash(pos, '#00ff9c', 28, dur);
  }

  /** 薛丁格：問號 + 粉紫粒子環繞 */
  quantum(pos, dur = 1.4) {
    for (let k = 0; k < 8; k++) {
      const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: this._qTex, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, color: new THREE.Color(2, 2, 2) }));
      const a0 = (k / 8) * Math.PI * 2;
      sp.scale.setScalar(0.38);
      this.add(sp, t => {
        const k2 = t / dur; if (k2 >= 1) return false;
        const a = a0 + t * 3, r = 0.9 - k2 * 0.6;
        sp.position.set(pos.x + Math.cos(a) * r, 0.5 + Math.sin(t * 4 + k) * 0.2, pos.z + Math.sin(a) * r);
        sp.material.opacity = Math.sin(k2 * Math.PI) * (0.5 + Math.random() * 0.5);
      });
    }
    const col = new THREE.Color('#ff4fd8'), col2 = new THREE.Color('#7af0ff');
    for (let k = 0; k < 80; k++) {
      const a = Math.random() * Math.PI * 2, r = rand(0.6, 1.4);
      this.emit({ x: pos.x + Math.cos(a) * r, y: rand(0.1, 1), z: pos.z + Math.sin(a) * r, vx: -Math.sin(a) * 2, vz: Math.cos(a) * 2, color: Math.random() < 0.5 ? col : col2, life: rand(0.8, 1.35), size: rand(0.05, 0.12), drag: 0.5 });
    }
  }

  /** 達爾文：DNA 雙螺旋 + 葉片（消除 70 個 setTimeout，改為單一幀同步推進） */
  helix(pos, color, dur = 1.3) {
    const c1 = new THREE.Color(color), c2 = new THREE.Color('#40e0d0');
    const N = 56;
    let emitted = 0;
    this.add(null, t => {
      const target = Math.min(N, Math.floor((t / 0.6) * N) + 1);
      while (emitted < target) {
        const k = emitted++;
        for (const s of [0, Math.PI]) {
          const a = k * 0.4 + s;
          this.emit({
            x: pos.x + Math.cos(a) * 0.45, y: 0.1 + (k / N) * 2.2, z: pos.z + Math.sin(a) * 0.45,
            vx: -Math.sin(a) * 0.3, vy: 0.4, vz: Math.cos(a) * 0.3,
            color: s ? c2 : c1, life: 1.05, size: 0.13, drag: 0.5,
          });
        }
      }
      return emitted < N;
    });
    for (let k = 0; k < 10; k++) {
      const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: this._leafTex, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, color: new THREE.Color(1.8, 1.8, 1.8) }));
      const a = Math.random() * Math.PI * 2, sp0 = rand(0.8, 2);
      sp.scale.setScalar(0.32);
      this.add(sp, t => {
        const k2 = t / dur; if (k2 >= 1) return false;
        sp.position.set(pos.x + Math.cos(a + t) * k2 * sp0, 0.3 + Math.sin(k2 * Math.PI) * 1.2, pos.z + Math.sin(a + t) * k2 * sp0);
        sp.material.rotation = t * 3; sp.material.opacity = Math.sin(k2 * Math.PI);
      });
    }
    this.shockwave(pos, color, 2.5, 0.8);
    this.flash(pos, color, 28, dur);
  }

  /** 目標格上的短暫光柱（共用圓柱幾何體） */
  pillar(pos, color, dur = 0.6) {
    const m = new THREE.Mesh(this._geo.pillar, pillarMaterial(color));
    m.position.set(pos.x, 1, pos.z);
    this.add(m, t => { const k = t / dur; if (k >= 1) return false; m.material.uniforms.uOpacity.value = Math.sin(k * Math.PI); m.scale.set(1 - k * 0.3, 1, 1 - k * 0.3); });
  }

  /** 馬保國：閃電五連鞭（零 GC 就地更新雙層絲帶 + 輕量青金電弧 + 「閃電五連鞭」浮空大字） */
  whipStrike(a, b, color = '#ffe14d', whipIdx = 0, dur = 0.42) {
    const SEGS = 18;
    const vCount = (SEGS + 1) * 2;
    const indices = [];
    for (let i = 0; i < SEGS; i++) {
      const k = i * 2;
      indices.push(k, k + 1, k + 2, k + 1, k + 3, k + 2);
    }

    const makeRibbon = (mat) => {
      const arr = new Float32Array(vCount * 3);
      const geo = new THREE.BufferGeometry();
      const attr = new THREE.BufferAttribute(arr, 3).setUsage(THREE.DynamicDrawUsage);
      geo.setAttribute('position', attr);
      geo.setIndex(indices);
      return { mesh: new THREE.Mesh(geo, mat), arr, attr };
    };

    const coreMat = this.glowMat('#ffffff', 1, 4.0);
    const whipMat = this.glowMat(color, 0.9, 3.4);
    const coreR = makeRibbon(coreMat);
    const whipR = makeRibbon(whipMat);
    const g = new THREE.Group();
    g.add(whipR.mesh, coreR.mesh);

    const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
    let sx = -dz, sz = dx;
    const sl = Math.hypot(sx, sz) || 1;
    sx /= sl; sz /= sl;
    const sign = whipIdx % 2 === 0 ? 1 : -1;

    const updateRibbons = (phase) => {
      const cArr = coreR.arr, wArr = whipR.arr;
      for (let i = 0; i <= SEGS; i++) {
        const u = i / SEGS;
        const sinU = Math.sin(u * Math.PI);
        const wave = Math.sin(u * Math.PI * 2 - phase * 14) * sinU * 0.62 * sign;
        const cx = a.x + dx * u + sx * wave;
        const cy = a.y + dy * u + sinU * 1.1 + Math.cos(u * Math.PI * 3 - phase * 10) * 0.12;
        const cz = a.z + dz * u + sz * wave;

        // 鞭身由手到梢逐漸變細，同時垂直與側面展開成發光帶
        const taper = 0.45 + 0.55 * sinU;
        const cw = 0.045 * taper;
        const ww = 0.14 * taper;
        const j = i * 6;
        // 核心白光帶（水平側展）
        cArr[j] = cx - sx * cw;     cArr[j + 1] = cy + cw * 0.4; cArr[j + 2] = cz - sz * cw;
        cArr[j + 3] = cx + sx * cw; cArr[j + 4] = cy - cw * 0.4; cArr[j + 5] = cz + sz * cw;
        // 外圍金雷帶（垂直+側展交叉）
        wArr[j] = cx - sx * ww * 0.5;     wArr[j + 1] = cy + ww; wArr[j + 2] = cz - sz * ww * 0.5;
        wArr[j + 3] = cx + sx * ww * 0.5; wArr[j + 4] = cy - ww; wArr[j + 5] = cz + sz * ww * 0.5;
      }
      coreR.attr.needsUpdate = true;
      whipR.attr.needsUpdate = true;
    };

    updateRibbons(0);
    this.add(g, t => {
      if (t >= dur) return false;
      updateRibbons(t);
      const o = 1 - t / dur;
      coreMat.opacity = o;
      whipMat.opacity = 0.9 * o;
    });

    // 伴隨輕量青金閃電弧線與鞭擊震波（零動態 PointLight 編譯、零 TubeGeometry 重建）
    this._jitterArc(a, b, '#6fe8ff', 0.28, 0.25, 0.65);
    this.shockwave(b, color, 1.35, 0.38, 0.04, 0.15);
    this.burst(b, color, 30, { speed: 4.5, size: 0.15, mix: '#6fe8ff' });
    this.flash(b, color, 35, 0.32);

    // 浮現「閃・電・五・連・鞭」大字特效
    const tex = this._whipTex[whipIdx % this._whipTex.length];
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({
      map: tex, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, color: new THREE.Color(2.2, 2.0, 1.4),
    }));
    sp.position.set(b.x, 0.65, b.z);
    sp.scale.setScalar(0.85);
    this.add(sp, t => {
      const k = t / 0.65;
      if (k >= 1) return false;
      sp.position.y = 0.65 + k * 0.9;
      const s = k < 0.2 ? 0.5 + (k / 0.2) * 0.55 : 1.05 - (k - 0.2) * 0.25;
      sp.scale.setScalar(s);
      sp.material.opacity = k < 0.7 ? 1 : 1 - (k - 0.7) / 0.3;
    });
  }

  /** 川普：關稅壁壘（共用磚牆幾何 + 精簡美金「$ / 稅 / WIN」雨 + 金紅藍煙火） */
  trumpWall(pos, targets, color = '#ff9d2e', dur = 1.25) {
    const allPos = [pos, ...targets];
    for (const p of allPos) {
      const wallG = new THREE.Group();
      const mat = this.glowMat('#ffbb44', 0.85, 2.5);
      for (let side = 0; side < 4; side++) {
        const brick = new THREE.Mesh(this._geo.brick, mat);
        const ang = (side * Math.PI) / 2;
        brick.position.set(Math.sin(ang) * 0.44, 0.28, Math.cos(ang) * 0.44);
        brick.rotation.y = ang;
        wallG.add(brick);
      }
      wallG.position.set(p.x, 0, p.z);
      wallG.scale.set(1, 0.01, 1);
      this.add(wallG, t => {
        const k = t / dur;
        if (k >= 1) return false;
        const h = k < 0.22 ? easeOutStep(k / 0.22) : k > 0.78 ? 1 - (k - 0.78) / 0.22 : 1;
        wallG.scale.set(1, Math.max(0.01, h), 1);
        mat.opacity = 0.85 * h;
      });
    }
    for (let k = 0; k < 16; k++) {
      const tex = this._trumpTex[k % this._trumpTex.length];
      const sp = new THREE.Sprite(new THREE.SpriteMaterial({
        map: tex, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, color: new THREE.Color(2.2, 1.9, 1.1),
      }));
      const baseP = allPos[k % allPos.length];
      const a = Math.random() * Math.PI * 2, r = rand(0.1, 0.9), delay = Math.random() * 0.35;
      sp.position.set(baseP.x + Math.cos(a) * r, 0.2, baseP.z + Math.sin(a) * r);
      sp.scale.setScalar(0.52);
      sp.material.opacity = 0;
      this.add(sp, t => {
        const k2 = (t - delay) / 0.95;
        if (k2 >= 1) return false;
        if (k2 < 0) return;
        sp.position.y = 0.2 + k2 * 1.9;
        sp.material.opacity = Math.sin(k2 * Math.PI);
      });
    }
    for (const tp of targets) {
      this.beam(new THREE.Vector3(pos.x, 0.35, pos.z), new THREE.Vector3(tp.x, 0.35, tp.z), '#ffbb44', 0.65, 0.06);
      this.burst(tp, '#ffbb44', 32, { speed: 4.5, size: 0.16, mix: '#4a90ff' });
    }
    this.shockwave(pos, color, 3.0, 0.85);
    this.flash(pos, color, 45, dur);
  }

  /** 劉真人：落點真情大印與護體赤金光陣 */
  liuSeal(pos, color = '#ff3864', dur = 1.1) {
    this.shockwave(pos, color, 3.0, 0.85);
    this.shockwave(pos, '#ffd700', 2.0, 0.6, 0.05, 0.14);
    this.flash(pos, color, 35, 0.55);

    const centerSeal = new THREE.Sprite(new THREE.SpriteMaterial({
      map: this._liuTex[4], transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, color: new THREE.Color(2.5, 1.8, 1.8),
    }));
    centerSeal.position.set(pos.x, 1.1, pos.z);
    centerSeal.scale.setScalar(1.15);
    this.add(centerSeal, t => {
      const k = t / dur;
      if (k >= 1) return false;
      centerSeal.position.y = 1.05 + Math.sin(k * Math.PI) * 0.45;
      centerSeal.material.opacity = Math.sin(k * Math.PI);
    });
  }

  /** 劉真人：九天真情神雷（共用圓柱幾何 + 輕量零 GC 折線電弧 + 「真情/專情/用心/負責」道印） */
  divineThunder(tp, idx = 0, color = '#ff3864', dur = 0.42) {
    const g = new THREE.Group();
    g.position.set(tp.x, 0, tp.z);

    const coreMat = this.glowMat('#ffffff', 1.0, 4.0);
    const auraCol = idx % 2 === 0 ? color : '#ffd700';
    const auraMat = this.glowMat(auraCol, 0.85, 3.5);

    const coreMesh = new THREE.Mesh(this._geo.thunderCore, coreMat);
    const auraMesh = new THREE.Mesh(this._geo.thunderAura, auraMat);
    coreMesh.position.y = 3.25;
    auraMesh.position.y = 3.25;
    g.add(coreMesh, auraMesh);

    this.add(g, t => {
      if (t >= dur) return false;
      const k = t / dur;
      const o = (1 - k) * (0.65 + Math.random() * 0.35);
      coreMat.opacity = o;
      auraMat.opacity = o * 0.85;
      g.rotation.y = t * 22;
      g.scale.set(1.0 + Math.sin(t * 70) * 0.28, 1.0, 1.0 + Math.cos(t * 80) * 0.28);
    });

    // 垂直狂暴天雷折線電弧（零 GC）
    const sky = new THREE.Vector3(tp.x, 6.5, tp.z);
    const ground = new THREE.Vector3(tp.x, 0.15, tp.z);
    this._jitterArc(sky, ground, '#ffffff', dur, 0.22, 0);
    this._jitterArc(sky, ground, auraCol, dur, 0.32, 0);

    this.shockwave(tp, '#ffd700', 1.4, 0.35, 0.03, 0.16);
    this.burst(tp, color, 24, { speed: 4.5, size: 0.15, mix: '#ffd700', gravity: -8 });
    this.flash(tp, auraCol, 32, 0.3);

    const sealTex = this._liuTex[idx % 4];
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({
      map: sealTex, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, color: new THREE.Color(2.3, 2.0, 1.5),
    }));
    sp.position.set(tp.x, 0.85, tp.z);
    sp.scale.setScalar(0.95);
    this.add(sp, t => {
      const k = t / 0.8;
      if (k >= 1) return false;
      sp.position.y = 0.75 + k * 0.95;
      sp.material.opacity = k < 0.7 ? 1 : 1 - (k - 0.7) / 0.3;
    });
  }

  /** 劉真人：真情天罰（向下相容） */
  heavenlyPunish(pos, targets, color = '#ff3864', dur = 1.35) {
    this.liuSeal(pos, color, dur);
    const strikeList = targets.length ? targets : [pos];
    let fired = 0;
    this.add(null, t => {
      while (fired < strikeList.length && t >= fired * 0.18) {
        this.divineThunder(strikeList[fired], fired, color, 0.42);
        fired++;
      }
      return fired < strikeList.length;
    });
  }

  /** 郭真人：落點資工防火牆穹頂 + 精簡 0/1 矩陣 + 「護駕」大印 */
  guoField(pos, color = '#00e5ff', dur = 1.15) {
    this.cage(pos, color, 1.5, 1.05);
    this.binary(pos, 0.9, 12);

    const guardSeal = new THREE.Sprite(new THREE.SpriteMaterial({
      map: this._guoTex[0], transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, color: new THREE.Color(1.6, 2.3, 2.5),
    }));
    guardSeal.position.set(pos.x, 1.3, pos.z);
    guardSeal.scale.setScalar(1.05);
    this.add(guardSeal, t => {
      const k = t / dur;
      if (k >= 1) return false;
      guardSeal.position.y = 1.1 + Math.sin(k * Math.PI) * 0.45;
      guardSeal.material.opacity = Math.sin(k * Math.PI);
    });
  }

  /** 郭真人：單發演算法青金雷射 + 輕量電弧 + 「資工/博士/忠誠」道印 */
  guoStrike(originPos, tp, idx = 0, color = '#00e5ff') {
    const a = new THREE.Vector3(originPos.x, 0.38, originPos.z);
    const b = new THREE.Vector3(tp.x, 0.32, tp.z);
    this.beam(a, b, color, 0.48, 0.06);
    this._jitterArc(a, b, '#ffd700', 0.34, 0.22, 0.25);
    this.pillar(tp, color, 0.65);
    this.shockwave(tp, color, 1.35, 0.38, 0.04, 0.14);
    this.burst(tp, color, 24, { speed: 4.5, size: 0.15, mix: '#ffd700' });
    this.flash(tp, color, 28, 0.32);

    const tex = this._guoTex[(idx + 1) % this._guoTex.length];
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({
      map: tex, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, color: new THREE.Color(1.7, 2.2, 2.4),
    }));
    sp.position.set(tp.x, 0.8, tp.z);
    sp.scale.setScalar(0.88);
    this.add(sp, t => {
      const k = t / 0.78;
      if (k >= 1) return false;
      sp.position.y = 0.7 + k * 0.85;
      sp.material.opacity = k < 0.7 ? 1 : 1 - (k - 0.7) / 0.3;
    });
  }

  /** 郭真人：資工護駕（向下相容） */
  guoGuard(pos, targets, color = '#00e5ff', dur = 1.3) {
    this.guoField(pos, color, dur);
    const strikeList = targets.length ? targets : [pos];
    let fired = 0;
    this.add(null, t => {
      while (fired < strikeList.length && t >= fired * 0.18) {
        this.guoStrike(pos, strikeList[fired], fired, color);
        fired++;
      }
      return fired < strikeList.length;
    });
  }
}

const easeOutStep = t => 1 - Math.pow(1 - Math.min(1, Math.max(0, t)), 3);

/** 愛因斯坦時空扭曲純 GPU Vertex Shader */
export function timeWarpMaterial(color = '#b388ff') {
  return new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: new THREE.Color(color).multiplyScalar(2.2) },
      uTime: { value: 0 },
      uProgress: { value: 0 },
      uOpacity: { value: 0 },
    },
    vertexShader: `
      uniform float uTime;
      uniform float uProgress;
      void main() {
        vec3 p = position;
        float r = length(p.xy);
        p.z = -1.2 * exp(-r * r * 0.6) * sin(uProgress * 3.14159265)
              + 0.08 * sin(r * 5.0 - uTime * 10.0) * (1.0 - uProgress);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
      }`,
    fragmentShader: `
      uniform vec3 uColor;
      uniform float uOpacity;
      void main() {
        gl_FragColor = vec4(uColor * uOpacity, uOpacity);
      }`,
    wireframe: true,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    toneMapped: false,
  });
}

export function accretionMaterial(strength = 1) {
  return new THREE.ShaderMaterial({
    uniforms: { uTime: { value: 0 }, uStrength: { value: strength } },
    vertexShader: `varying vec2 vUv; varying vec3 vP; void main(){ vUv = uv; vP = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
    fragmentShader: `
      uniform float uTime; uniform float uStrength; varying vec3 vP;
      float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1,311.7))) * 43758.5453); }
      float noise(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.0-2.0*f);
        return mix(mix(hash(i),hash(i+vec2(1,0)),f.x), mix(hash(i+vec2(0,1)),hash(i+vec2(1,1)),f.x), f.y); }
      void main(){
        float r = length(vP.xy); float a = atan(vP.y, vP.x);
        float rn = clamp((r - 0.45) / 0.85, 0.0, 1.0);
        float swirl = a * 3.0 + uTime * 4.0 - r * 6.0;
        float n = noise(vec2(swirl, r * 8.0)) * 0.6 + noise(vec2(swirl * 2.0, r * 16.0)) * 0.4;
        float inner = smoothstep(0.0, 0.08, rn) * (1.0 - smoothstep(0.35, 1.0, rn));
        vec3 hot = vec3(1.0, 0.85, 0.55), warm = vec3(1.0, 0.35, 0.08);
        vec3 col = mix(hot, warm, rn) * (0.6 + n * 1.2) * 3.0 * uStrength;
        float alpha = inner * (0.5 + n * 0.6);
        gl_FragColor = vec4(col * alpha, alpha);
      }`,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, toneMapped: false,
  });
}

export function pillarMaterial(color) {
  return new THREE.ShaderMaterial({
    uniforms: { uColor: { value: new THREE.Color(color).multiplyScalar(2.5) }, uOpacity: { value: 1 } },
    vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
    fragmentShader: `uniform vec3 uColor; uniform float uOpacity; varying vec2 vUv;
      void main(){ float a = pow(1.0 - vUv.y, 2.0) * uOpacity; gl_FragColor = vec4(uColor * a, a); }`,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, toneMapped: false,
  });
}

export function disposeDeep(obj) {
  const seenGeo = new Set();
  const seenMat = new Set();
  obj.traverse?.(o => {
    if (o.geometry && !o.geometry.userData?.shared && !seenGeo.has(o.geometry)) {
      seenGeo.add(o.geometry);
      o.geometry.dispose();
    }
    if (o.material) {
      const ms = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of ms) {
        if (m && !m.userData?.shared && !seenMat.has(m)) {
          seenMat.add(m);
          m.dispose();
        }
      }
    }
  });
}
