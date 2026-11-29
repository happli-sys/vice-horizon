export const INTERIORS = [
  {
    id: 'safehouse',
    name: 'THE FLAMINGO ROOM',
    label: '安全屋',
    kicker: 'SAFEHOUSE / 01',
    description: '你的海岸公寓。换装、休息、查看生涯并保存进度。',
    entry: { x: 594.5, z: 56.5 },
    exit: { x: 592.0, z: 51.5 },
    accent: '#ff4f87',
    hours: '全天开放',
    actions: ['wardrobe', 'rest', 'save', 'stats'],
  },
  {
    id: 'garage',
    name: 'NIGHT SHIFT GARAGE',
    label: '车库',
    kicker: 'GARAGE / 02',
    description: '维修当前车辆并购买性能升级。灯光下有股机油和金属的味道。',
    entry: { x: 579.0, z: -12.5 },
    exit: { x: 582.0, z: -7.0 },
    accent: '#62e8cf',
    hours: '全天开放',
    actions: ['repair', 'upgrade-engine', 'upgrade-tires', 'upgrade-brakes', 'save'],
  },
  {
    id: 'market',
    name: 'COASTLINE MARKET',
    label: '便利店',
    kicker: 'MARKET / 03',
    description: '医疗用品、护甲与弹药。柜台后的霓虹灯永远有点接触不良。',
    entry: { x: 586.8, z: -79.0 },
    exit: { x: 590.0, z: -73.0 },
    accent: '#ffc85a',
    hours: '06:00–02:00',
    actions: ['medical', 'armor', 'ammo', 'save'],
  },
  {
    id: 'club',
    name: 'VELVET AFTER HOURS',
    label: '夜店',
    kicker: 'CLUB / 04',
    description: '音乐、霓虹和凌晨两点之后的城市。可在这里休息到深夜。',
    entry: { x: 601.0, z: 151.0 },
    exit: { x: 596.0, z: 145.0 },
    accent: '#a86bff',
    hours: '20:00–05:00',
    actions: ['rest-night', 'save'],
  },
];

export const INTERIOR_BY_ID = new Map(INTERIORS.map((interior) => [interior.id, interior]));

export function validateInteriorCatalog() {
  const ids = new Set();
  const errors = [];
  for (const interior of INTERIORS) {
    if (!interior.id || ids.has(interior.id)) errors.push(`Interior id invalid or duplicated: ${interior.id}`);
    ids.add(interior.id);
    for (const key of ['entry', 'exit']) {
      if (!Number.isFinite(interior[key]?.x) || !Number.isFinite(interior[key]?.z)) {
        errors.push(`Interior ${interior.id} has invalid ${key} point.`);
      }
    }
    if (!Array.isArray(interior.actions) || !interior.actions.length) errors.push(`Interior ${interior.id} has no actions.`);
  }
  return errors;
}

export class InteriorSystem {
  constructor(game) {
    this.game = game;
    this.activeId = null;
    this.nearbyId = null;
    this.elements = null;
  }

  bindUI() {
    this.elements = {
      screen: document.getElementById('interior-screen'),
      title: document.getElementById('interior-title'),
      kicker: document.getElementById('interior-kicker'),
      description: document.getElementById('interior-description'),
      hours: document.getElementById('interior-hours'),
      actions: document.getElementById('interior-actions'),
      status: document.getElementById('interior-status'),
      exit: document.getElementById('interior-exit'),
    };
    this.elements.actions?.addEventListener('click', (event) => {
      const button = event.target.closest?.('[data-interior-action]');
      if (button) this.runAction(button.dataset.interiorAction);
    });
    this.elements.exit?.addEventListener('click', () => this.leave());
  }

  get active() {
    return this.activeId ? INTERIOR_BY_ID.get(this.activeId) : null;
  }

  findNearby(position) {
    if (!position) return null;
    let best = null;
    for (const interior of INTERIORS) {
      const distance = Math.hypot(position.x - interior.entry.x, position.z - interior.entry.z);
      if (distance <= 4.2 && (!best || distance < best.distance)) best = { interior, distance };
    }
    return best?.interior ?? null;
  }

  enter(id) {
    const interior = INTERIOR_BY_ID.get(id);
    if (!interior || this.activeId || !this.game.started) return false;
    if (this.game.mode === 'vehicle') {
      this.game.toast('请先下车再进入室内');
      return false;
    }
    if (this.game.carjackState) return false;
    this.activeId = id;
    this.game.lastInteriorId = id;
    this.game.setPaused(true);
    this.game.ui['pause-screen'].hidden = true;
    this.game.wardrobeMode = false;
    this.game.studioMode = false;
    this.game.keys = {};
    this.game.resetTouchInputs();
    this.render();
    if (this.elements.screen) {
      this.elements.screen.hidden = false;
      this.elements.screen.dataset.interior = id;
      this.elements.screen.style.setProperty('--interior-accent', interior.accent);
    }
    this.setStatus(`${interior.label} · 已进入`);
    this.game.audio.tone(420, 0.09, 'triangle', 0.025);
    this.game.focusModal('interior-screen', '.interior-action, #interior-exit');
    return true;
  }

  leave() {
    if (!this.activeId) return;
    const interior = this.active;
    this.activeId = null;
    if (this.elements.screen) this.elements.screen.hidden = true;
    if (interior) {
      this.game.player.position.set(interior.exit.x, this.game.city.getGroundHeight(interior.exit.x, interior.exit.z), interior.exit.z);
      this.game.cameraYaw = this.game.player.rotation.y;
    }
    this.game.setPaused(false);
    this.game.scheduleSave('interior-exit', 300);
  }

  render() {
    const interior = this.active;
    if (!interior || !this.elements) return;
    this.elements.title.textContent = interior.name;
    this.elements.kicker.textContent = interior.kicker;
    this.elements.description.textContent = interior.description;
    this.elements.hours.textContent = interior.hours;
    const labels = {
      wardrobe: '打开衣橱',
      rest: '休息到清晨',
      save: '保存进度',
      stats: '查看生涯',
      repair: '维修车辆',
      upgrades: '车辆升级',
      'upgrade-engine': '升级引擎',
      'upgrade-tires': '升级轮胎',
      'upgrade-brakes': '升级刹车',
      medical: '购买医疗',
      armor: '购买护甲',
      ammo: '补充弹药',
      'rest-night': '休息到深夜',
    };
    this.elements.actions.innerHTML = interior.actions.map((action) => `
      <button type="button" class="interior-action" data-interior-action="${action}">
        <span>${labels[action] ?? action}</span><i>→</i>
      </button>
    `).join('');
  }

  setStatus(message, error = false) {
    if (!this.elements?.status) return;
    this.elements.status.textContent = message;
    this.elements.status.classList.toggle('error', error);
  }

  runAction(action) {
    if (!this.active) return;
    const game = this.game;
    if (action === 'wardrobe') {
      game.toggleWardrobe(true);
      return;
    }
    if (action === 'rest') {
      game.environment.setTimeOfDay(6.4, { announce: true });
      game.health = 100;
      game.armor = Math.max(game.armor, 25);
      this.setStatus('睡了一觉 · 生命恢复，时间来到清晨');
      game.scheduleSave('interior-rest', 200);
      return;
    }
    if (action === 'rest-night') {
      game.environment.setTimeOfDay(23.2, { announce: true });
      this.setStatus('休息片刻 · 城市进入深夜');
      game.scheduleSave('interior-rest-night', 200);
      return;
    }
    if (action === 'save') {
      game.saveNow('interior', { silent: false }).then(() => this.setStatus('进度已保存')).catch(() => this.setStatus('保存失败', true));
      return;
    }
    if (action === 'stats') {
      const c = game.career;
      this.setStatus(`LEVEL ${c.level} · 完成 ${c.completedContracts} 单 · 竞速胜场 ${c.raceWins} · 累计收入 $${c.totalEarned}`);
      return;
    }
    if (action === 'repair') {
      this.repairVehicle();
      return;
    }
    if (action === 'upgrades') {
      this.setStatus(`引擎 Lv${game.career.upgrades.engine} · 轮胎 Lv${game.career.upgrades.tires} · 刹车 Lv${game.career.upgrades.brakes}`);
      return;
    }
    if (action.startsWith('upgrade-')) {
      const type = action.slice('upgrade-'.length);
      const labels = { engine: '引擎', tires: '轮胎', brakes: '刹车' };
      if (!(type in game.career.upgrades)) return;
      if (game.career.upgrades[type] >= 3) {
        this.setStatus(`${labels[type]}已经满级`);
        return;
      }
      const cost = game.career.upgradeCost(type);
      if (game.cash < cost) {
        this.setStatus(`资金不足 · 需要 $${cost}`, true);
        return;
      }
      game.purchaseUpgrade(type);
      this.setStatus(`${labels[type]}升级完成 · Lv${game.career.upgrades[type]} · 花费 $${cost}`);
      return;
    }
    if (action === 'medical') {
      if (game.health >= 100) return this.setStatus('生命值已经满了');
      if (game.cash < 120) return this.setStatus('资金不足 · 需要 $120', true);
      game.purchaseMedical();
      this.setStatus(`HP ${Math.round(game.health)} / 100`);
      return;
    }
    if (action === 'armor') {
      if (game.armor >= 100) return this.setStatus('护甲已经满了');
      if (game.cash < 320) return this.setStatus('资金不足 · 需要 $320', true);
      game.purchaseArmor();
      this.setStatus(`AR ${Math.round(game.armor)} / 100`);
      return;
    }
    if (action === 'ammo') {
      const maxReserve = game.weaponId === 'smg' ? 96 : 72;
      if (game.weapon.reserve >= maxReserve) return this.setStatus('备用弹药已经满了');
      if (game.cash < 90) return this.setStatus('资金不足 · 需要 $90', true);
      game.purchaseAmmo();
      this.setStatus(`备用弹药 ${game.weapon.reserve}`);
      return;
    }
  }

  repairVehicle() {
    const game = this.game;
    const car = game.playerCar ?? game.vehicles.find((candidate) => candidate.userData.vehicle?.isPlayer);
    const data = car?.userData.vehicle;
    if (!data) {
      this.setStatus('车库内没有需要维修的车辆', true);
      return;
    }
    if (data.health >= 100) {
      this.setStatus('车辆状态已经完好');
      return;
    }
    if (!game.spendCash(260)) {
      this.setStatus('资金不足', true);
      return;
    }
    data.health = 100;
    data.collisionHits = 0;
    data.burning = false;
    data.burnTimer = 0;
    game.finishPurchase('车辆维修完成 · <b>100%</b>');
    this.setStatus('车辆维修完成 · 100%');
  }
}
