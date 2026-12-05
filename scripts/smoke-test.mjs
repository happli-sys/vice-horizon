import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import process from 'node:process';
import { chromium } from 'playwright-core';

const PORT = 4175;
const BASE = `http://localhost:${PORT}`;
const chromeCandidates = [
  process.env.CHROME_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
].filter(Boolean);
const executablePath = chromeCandidates.find((candidate) => existsSync(candidate));

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function waitForServer(timeoutMs = 20000) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    try {
      const response = await fetch(BASE, { cache: 'no-store' });
      if (response.ok) return;
    } catch {
      // Preview server is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error('Preview server did not start in time.');
}

async function openGame(browser, options = {}) {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    ...options.context,
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  await page.goto(`${BASE}/?diag=1`, { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForSelector('#loading.gone', { timeout: 45000 });
  return { context, page, errors };
}

const preview = spawn('npm', ['run', 'preview', '--', '--port', String(PORT), '--strictPort'], {
  cwd: process.cwd(),
  stdio: 'ignore',
  shell: process.platform === 'win32',
});
let browser;
try {
  await waitForServer();
  assert(executablePath, 'Chrome not found. Set CHROME_PATH and retry.');
  browser = await chromium.launch({ headless: true, executablePath });

  const desktop = await openGame(browser);
  const titleState = await desktop.page.evaluate(() => ({
    mapHidden: getComputedStyle(document.getElementById('map-wrap')).visibility === 'hidden',
    touchHidden: getComputedStyle(document.querySelector('.touch-ui')).visibility === 'hidden',
    coral: getComputedStyle(document.documentElement).getPropertyValue('--coral').trim(),
    time: window.__VICE_HORIZON__.environment.clockLabel(),
  }));
  await desktop.page.click('#start-button');
  await desktop.page.waitForTimeout(350);
  const baseline = await desktop.page.evaluate(() => {
    const game = window.__VICE_HORIZON__;
    const roadSegments = [];
    for (const route of game.city.trafficRoutes) {
      for (let i = 1; i < route.points.length; i += 1) {
        const a = route.points[i - 1];
        const b = route.points[i];
        roadSegments.push({ ax: a[0], az: a[1], bx: b[0], bz: b[1], width: route.width });
      }
    }
    const distanceToRoad = (x, z) => {
      let best = Infinity;
      let width = 0;
      for (const segment of roadSegments) {
        const vx = segment.bx - segment.ax;
        const vz = segment.bz - segment.az;
        const lengthSq = vx * vx + vz * vz || 1;
        const t = Math.max(0, Math.min(1, ((x - segment.ax) * vx + (z - segment.az) * vz) / lengthSq));
        const distance = Math.hypot(x - (segment.ax + vx * t), z - (segment.az + vz * t));
        if (distance < best) {
          best = distance;
          width = segment.width;
        }
      }
      return { distance: best, width };
    };
    const roadObstacles = game.city.propColliders.filter((collider) => {
      const x = (collider.minX + collider.maxX) * 0.5;
      const z = (collider.minZ + collider.maxZ) * 0.5;
      const road = distanceToRoad(x, z);
      return road.distance < road.width * 0.5 - 0.05;
    }).length;
    return {
      version: window.__VH_VERSION__,
      quality: game.quality,
      bloom: game.bloomPass.enabled,
      bloomStrength: game.bloomPass.strength,
      fog: game.scene.fog?.color?.getHexString(),
      themeCoral: getComputedStyle(document.documentElement).getPropertyValue('--coral').trim(),
      pipeline: Boolean(game.renderPipeline),
      msaa: game.composer?.renderTarget1?.samples ?? 0,
      cloudCover: game.environment.cloudCover,
      touch: game.touchMode,
      vehicles: game.vehicles.length,
      pedestrians: game.pedestrians.length,
      crossings: game.city.pedestrianRoutes.filter((route) => route.crossing).length,
      trafficSignals: game.scene.getObjectByName('DynamicTrafficSignals')?.count ?? 0,
      weather: game.environment.weather,
      playerModular: Boolean(game.player.userData.rig?.modular),
      playerOutfit: game.player.userData.rig?.outfitId,
      wardrobeSlots: document.querySelectorAll('.wardrobe-slot').length,
      interiors: game.worldInteriorMarkers.length,
      navNodes: game.navigation?.nodes?.size ?? 0,
      contentErrors: window.__VH_CONTENT_ERRORS__ ?? [],
      npcsModular: game.pedestrians.every((npc) => npc.userData.rig?.modular),
      removedRoadObstacles: game.city.removedRoadObstacles,
      roadObstacles,
      limits: Object.fromEntries(['sedan', 'truck', 'motorcycle'].map((type) => {
        const vehicle = game.vehicles.find((candidate) => candidate.userData.vehicle.type === type);
        return [type, vehicle?.userData.vehicle.collisionLimit ?? null];
      })),
    };
  });
  assert(baseline.version, 'Build version is missing.');
  assert(titleState.mapHidden && titleState.touchHidden, 'Gameplay HUD leaks through the title screen.');
  assert(titleState.coral === '#c56d5a' && baseline.themeCoral === '#c56d5a', 'SUNBURN COAST UI palette is missing.');
  assert(titleState.time.startsWith('14:'), `Default light is not the coastal afternoon: ${titleState.time}.`);
  assert(baseline.fog !== 'b98682', 'Legacy sunset fog colour is still active.');
  assert(baseline.bloomStrength <= 0.3, `Bloom is overpowering the scene: ${baseline.bloomStrength}.`);
  assert(baseline.quality === 'cinematic', `Desktop default quality was ${baseline.quality}.`);
  assert(baseline.bloom, 'Desktop cinematic quality did not enable Bloom.');
  assert(baseline.pipeline && baseline.msaa >= 4, 'Desktop HDR/MSAA render pipeline is incomplete.');
  assert(baseline.cloudCover >= 0.2, 'Atmospheric sky state is missing.');
  assert(baseline.vehicles >= 90, 'Vehicle baseline is incomplete.');
  assert(baseline.pedestrians >= 130, 'Pedestrian baseline is incomplete.');
  assert(baseline.crossings >= 10 && baseline.trafficSignals >= 12, 'Dynamic traffic system is incomplete.');
  assert(baseline.weather === 'clear', 'Default weather changed unexpectedly.');
  assert(baseline.playerModular && baseline.playerOutfit === 'coast-casual', 'The coastal modular protagonist failed to initialize.');
  assert(baseline.wardrobeSlots === 6, 'Wardrobe 2.0 did not initialize six independent slots.');
  assert(baseline.interiors === 4, 'Interior catalog did not initialize four locations.');
  assert(baseline.navNodes > 1000, 'Road navigation graph did not initialize.');
  assert(baseline.contentErrors.length === 0, `Content validation failed: ${baseline.contentErrors.join('; ')}`);
  assert(baseline.npcsModular, 'One or more pedestrians still use the legacy character rig.');
  assert(baseline.roadObstacles === 0, `${baseline.roadObstacles} static props still block the drivable street network.`);
  assert(baseline.limits.sedan === 15 && baseline.limits.truck === 30 && baseline.limits.motorcycle === 10, 'Vehicle durability limits changed unexpectedly.');

  const arrowBefore = await desktop.page.evaluate(() => {
    const game = window.__VICE_HORIZON__;
    return { x: game.player.position.x, z: game.player.position.z, tilt: game.cameraTilt };
  });
  await desktop.page.keyboard.down('ArrowUp');
  await desktop.page.waitForTimeout(320);
  await desktop.page.keyboard.up('ArrowUp');
  const arrowAfter = await desktop.page.evaluate(() => {
    const game = window.__VICE_HORIZON__;
    return { x: game.player.position.x, z: game.player.position.z, tilt: game.cameraTilt };
  });
  assert(Math.hypot(arrowAfter.x - arrowBefore.x, arrowAfter.z - arrowBefore.z) < 0.02, 'Arrow keys still move the player.');
  assert(Math.abs(arrowAfter.tilt - arrowBefore.tilt) > 0.02, 'Arrow keys no longer control the camera.');
  await desktop.page.evaluate(() => { window.__VICE_HORIZON__.cameraTilt = 0.16; });

  await desktop.page.keyboard.press('Escape');
  await desktop.page.waitForSelector('#pause-screen:not([hidden])', { timeout: 5000 });
  await desktop.page.waitForTimeout(180);
  const pauseAudit = await desktop.page.evaluate(() => {
    const game = window.__VICE_HORIZON__;
    const screen = document.getElementById('pause-screen');
    screen.scrollTop = 260;
    const disabledServices = ['service-medical', 'service-armor', 'service-ammo', 'service-repair', 'upgrade-engine']
      .every((id) => document.getElementById(id).disabled);
    return {
      focus: document.activeElement.id,
      scrollable: screen.scrollHeight > screen.clientHeight && screen.scrollTop > 0,
      disabledServices,
    };
  });
  assert(pauseAudit.focus === 'resume-button' && pauseAudit.scrollable, 'Pause focus or scrolling is broken.');
  assert(pauseAudit.disabledServices, 'Pause menu still bypasses garage and market services.');
  const resetFirstClick = await desktop.page.evaluate(() => {
    const game = window.__VICE_HORIZON__;
    game.cash = 54321;
    const button = document.getElementById('reset-button');
    button.click();
    return {
      cash: game.cash,
      confirming: button.classList.contains('confirming'),
      text: button.textContent,
    };
  });
  assert(resetFirstClick.cash === 54321 && resetFirstClick.confirming && resetFirstClick.text.includes('确认'), 'Reset became destructive on the first click.');
  await desktop.page.evaluate(() => {
    const game = window.__VICE_HORIZON__;
    window.clearTimeout(game.resetConfirmTimer);
    game.resetConfirmUntil = 0;
    const button = document.getElementById('reset-button');
    button.classList.remove('confirming');
    button.textContent = '重置进度并回到出生点';
  });
  await desktop.page.click('#wardrobe-menu-button');
  await desktop.page.waitForSelector('#wardrobe-screen:not([hidden])', { timeout: 5000 });
  await desktop.page.waitForTimeout(120);
  const wardrobeFromPause = await desktop.page.evaluate(() => ({
    focus: document.activeElement.id,
    pauseHidden: document.getElementById('pause-screen').hidden,
  }));
  assert(wardrobeFromPause.focus === 'wardrobe-close' && wardrobeFromPause.pauseHidden, 'Wardrobe modal focus or pause handoff failed.');
  await desktop.page.keyboard.press('Escape');
  await desktop.page.waitForTimeout(140);
  const wardrobeBackToPause = await desktop.page.evaluate(() => ({
    pauseHidden: document.getElementById('pause-screen').hidden,
    focus: document.activeElement.id,
    wardrobe: window.__VICE_HORIZON__.wardrobeMode,
  }));
  assert(!wardrobeBackToPause.pauseHidden && !wardrobeBackToPause.wardrobe && wardrobeBackToPause.focus === 'resume-button', 'Closing wardrobe from pause did not return to pause.');
  await desktop.page.click('#resume-button');
  await desktop.page.waitForTimeout(140);

  await desktop.page.keyboard.press('p');
  await desktop.page.waitForSelector('#pose-studio:not([hidden])', { timeout: 5000 });
  await desktop.page.evaluate(() => {
    for (const [id, value] of [['pose-fov', '68'], ['pose-exposure', '0.4']]) {
      const input = document.getElementById(id);
      input.value = value;
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }
  });
  await desktop.page.click('#pose-time');
  await desktop.page.click('#pose-weather');
  await desktop.page.waitForTimeout(120);
  const poseState = await desktop.page.evaluate(() => {
    const game = window.__VICE_HORIZON__;
    return {
      active: game.poseStudio.active,
      fov: game.camera.fov,
      exposure: game.poseStudio.exposure,
      time: document.getElementById('pose-time').textContent,
      weather: document.getElementById('pose-weather').textContent,
    };
  });
  assert(poseState.active && Math.abs(poseState.fov - 68) < 0.6, 'Pose Studio lens control failed.');
  assert(Math.abs(poseState.exposure - 0.4) < 0.01, 'Pose Studio exposure control failed.');
  assert(poseState.time.includes(':') && poseState.weather.includes('：'), 'Pose Studio environment controls failed.');
  await desktop.page.evaluate(() => document.getElementById('pose-close').click());
  await desktop.page.waitForTimeout(120);

  await desktop.page.evaluate(() => {
    const game = window.__VICE_HORIZON__;
    game.career.level = 5;
    game.cash = 10000;
  });
  await desktop.page.keyboard.press('o');
  await desktop.page.waitForSelector('#wardrobe-screen:not([hidden])', { timeout: 5000 });
  await desktop.page.click('[data-wardrobe-slot="top"]');
  await desktop.page.click('.wardrobe-card[data-wardrobe-item="punk-wave"]');
  await desktop.page.waitForFunction(() => window.__VICE_HORIZON__.playerAppearance.top === 'punk-wave');
  await desktop.page.click('[data-wardrobe-slot="outer"]');
  await desktop.page.click('.wardrobe-card[data-wardrobe-item="orbit-harness"]');
  await desktop.page.click('.wardrobe-card[data-wardrobe-item="orbit-harness"]');
  await desktop.page.waitForFunction(() => window.__VICE_HORIZON__.playerAppearance.outer === 'orbit-harness');
  await desktop.page.click('[data-wardrobe-slot="accessory"]');
  await desktop.page.click('.wardrobe-card[data-wardrobe-item="visor"]');
  await desktop.page.click('.wardrobe-card[data-wardrobe-item="visor"]');
  await desktop.page.waitForFunction(() => window.__VICE_HORIZON__.playerAppearance.accessory === 'visor');
  await desktop.page.click('[data-colorway="aqua"]');
  await desktop.page.waitForTimeout(160);
  const wardrobeState = await desktop.page.evaluate(() => {
    const game = window.__VICE_HORIZON__;
    return {
      active: game.wardrobeMode,
      appearance: game.playerAppearance,
      rigAppearance: game.player.userData.rig.appearance,
      colorway: game.player.userData.rig.colorwayId,
      cards: document.querySelectorAll('.wardrobe-card').length,
      slots: document.querySelectorAll('.wardrobe-slot').length,
      selected: document.querySelector('.wardrobe-card.selected')?.dataset.wardrobeItem,
      unlocks: [...game.wardrobeUnlocks],
      cash: game.cash,
    };
  });
  assert(wardrobeState.active && wardrobeState.appearance.top === 'punk-wave' && wardrobeState.appearance.outer === 'orbit-harness', 'Wardrobe independent top/outer swap failed.');
  assert(wardrobeState.appearance.accessory === 'visor' && wardrobeState.rigAppearance?.accessory === 'visor', 'Wardrobe accessory layer did not reach the runtime rig.');
  assert(wardrobeState.colorway === 'aqua' && wardrobeState.cards >= 6 && wardrobeState.slots === 6 && wardrobeState.selected === 'visor', 'Wardrobe 2.0 UI or colorway state failed.');
  assert(wardrobeState.unlocks.includes('outer:orbit-harness') && wardrobeState.unlocks.includes('accessory:visor') && wardrobeState.cash === 7900, 'Wardrobe unlock purchase failed.');
  await desktop.page.click('#wardrobe-close');
  await desktop.page.waitForTimeout(150);
  const wardrobeClosed = await desktop.page.evaluate(() => ({
    hidden: document.getElementById('wardrobe-screen').hidden,
    paused: window.__VICE_HORIZON__.paused,
  }));
  assert(wardrobeClosed.hidden && !wardrobeClosed.paused, 'Wardrobe did not return to gameplay cleanly.');

  await desktop.page.keyboard.press('m');
  await desktop.page.waitForSelector('#world-map-screen:not([hidden])', { timeout: 5000 });
  await desktop.page.waitForTimeout(120);
  const mapFocus = await desktop.page.evaluate(() => document.activeElement.id);
  assert(mapFocus === 'world-map-close', 'World map did not receive keyboard focus.');
  const mapBox = await desktop.page.locator('#world-map-canvas').boundingBox();
  await desktop.page.mouse.click(mapBox.x + mapBox.width * 0.54, mapBox.y + mapBox.height * 0.46);
  await desktop.page.waitForTimeout(180);
  const mapState = await desktop.page.evaluate(() => {
    const game = window.__VICE_HORIZON__;
    const filterCounts = {};
    for (const button of document.querySelectorAll('[data-map-filter]')) {
      button.click();
      filterCounts[button.dataset.mapFilter] = document.querySelectorAll('.world-map-poi').length;
    }
    document.querySelector('[data-map-filter="all"]').click();
    return {
      active: game.mapMode,
      waypoint: game.waypointTarget,
      route: game.routePoints.length,
      pois: document.querySelectorAll('.world-map-poi').length,
      filters: document.querySelectorAll('[data-map-filter]').length,
      filterCounts,
    };
  });
  assert(mapState.active && mapState.waypoint && mapState.route > 1, 'Full map waypoint or road route failed.');
  assert(mapState.pois === 4 && mapState.filters === 3, 'Full map POI filters failed.');
  assert(mapState.filterCounts.all === 4 && mapState.filterCounts.services === 3 && mapState.filterCounts.nightlife === 1, 'Map filter categories are redundant or incorrect.');
  await desktop.page.click('#world-map-close');
  await desktop.page.waitForTimeout(160);

  await desktop.page.evaluate(() => {
    const game = window.__VICE_HORIZON__;
    const entry = game.worldInteriorMarkers.find((marker) => marker.interior.id === 'safehouse').interior.entry;
    game.player.position.set(entry.x, game.city.getGroundHeight(entry.x, entry.z), entry.z);
  });
  await desktop.page.waitForTimeout(140);
  await desktop.page.keyboard.press('e');
  await desktop.page.waitForSelector('#interior-screen:not([hidden])', { timeout: 5000 });
  const interiorState = await desktop.page.evaluate(() => ({
    active: window.__VICE_HORIZON__.interiorSystem.activeId,
    paused: window.__VICE_HORIZON__.paused,
    title: document.getElementById('interior-title').textContent,
    actions: document.querySelectorAll('.interior-action').length,
  }));
  assert(interiorState.active === 'safehouse' && interiorState.paused && interiorState.actions >= 3, 'Safehouse interior interaction failed.');
  await desktop.page.click('[data-interior-action="wardrobe"]');
  await desktop.page.waitForSelector('#wardrobe-screen:not([hidden])', { timeout: 5000 });
  await desktop.page.click('#wardrobe-close');
  await desktop.page.waitForTimeout(120);
  const interiorReturn = await desktop.page.evaluate(() => ({
    interiorHidden: document.getElementById('interior-screen').hidden,
    paused: window.__VICE_HORIZON__.paused,
  }));
  assert(!interiorReturn.interiorHidden && interiorReturn.paused, 'Wardrobe did not return to the active interior.');
  await desktop.page.click('#interior-exit');
  await desktop.page.waitForTimeout(160);
  const interiorExit = await desktop.page.evaluate(() => ({
    active: window.__VICE_HORIZON__.interiorSystem.activeId,
    paused: window.__VICE_HORIZON__.paused,
  }));
  assert(!interiorExit.active && !interiorExit.paused, 'Interior exit did not return to the city.');

  const policeState = await desktop.page.evaluate(() => {
    const game = window.__VICE_HORIZON__;
    game.setWanted(0);
    game.policeCars.forEach((car) => { car.visible = false; });
    const hiddenCrimeReported = game.reportCrime(2, { x: game.worldBounds.minX + 10, z: game.worldBounds.minZ + 10 }, { witnessRange: 2, policeRange: 2, silent: true });
    game.setWanted(3);
    game.activatePolice();
    game.policePhase = 'search';
    game.policeSearchTimer = 0;
    game.policeSearchDuration = 10;
    game.updateWantedHud();
    return {
      hiddenCrimeReported,
      heat: game.heat,
      phase: game.policePhase,
      hud: document.getElementById('wanted-copy').textContent,
      units: game.policeCars.filter((car) => car.userData.vehicle.chasing).length,
    };
  });
  assert(!policeState.hiddenCrimeReported && policeState.heat === 3, 'Unwitnessed crime incorrectly created immediate heat.');
  assert(policeState.phase === 'search' && policeState.hud.includes('SEARCH') && policeState.units >= 5, 'Police search phase or 3-star response failed.');
  await desktop.page.evaluate(() => {
    const game = window.__VICE_HORIZON__;
    game.setWanted(3);
    game.cash = 5000;
    game.career.completedContracts = 2;
    game.arrestPlayer();
  });
  const arrestState = await desktop.page.evaluate(() => ({
    cash: window.__VICE_HORIZON__.cash,
    heat: window.__VICE_HORIZON__.heat,
    completed: window.__VICE_HORIZON__.career.completedContracts,
    busted: window.__VICE_HORIZON__.bustedCount,
  }));
  assert(arrestState.cash === 4250 && arrestState.heat === 0 && arrestState.completed === 2 && arrestState.busted === 1, 'Arrest fine or career retention failed.');

  await desktop.page.evaluate(async () => {
    const game = window.__VICE_HORIZON__;
    game.career.completedContracts = 0;
    game.startContract(1);
    game.beginContractDelivery();
    game.elapsed += 2;
    game.completeContract();
    const car = game.findNearestVehicle(90);
    game.enterVehicle(car, { driverPulled: true });
    car.position.set(game.city.spawn.x + 14, game.city.getGroundHeight(game.city.spawn.x + 14, game.city.spawn.z - 24), game.city.spawn.z - 24);
    game.cash = 7777;
    game.health = 63;
    game.armor = 42;
    game.weapon.ammo = 7;
    game.weapon.reserve = 31;
    await game.saveNow('smoke-test', { silent: true });
  });
  await desktop.page.reload({ waitUntil: 'domcontentloaded' });
  await desktop.page.waitForSelector('#loading.gone', { timeout: 45000 });
  const continueLabel = await desktop.page.locator('#start-button span').textContent();
  assert(continueLabel === '继续生涯', 'Saved game did not expose the continue action.');
  await desktop.page.click('#start-button');
  await desktop.page.waitForTimeout(450);
  const restored = await desktop.page.evaluate(() => {
    const game = window.__VICE_HORIZON__;
    return {
      cash: game.cash,
      mode: game.mode,
      vehicle: Boolean(game.playerCar),
      completed: game.career.completedContracts,
      health: game.health,
      armor: game.armor,
      ammo: game.weapon.ammo,
      reserve: game.weapon.reserve,
      appearance: game.playerAppearance,
      colorway: game.playerColorwayId,
      waypoint: game.waypointTarget,
      unlocks: [...game.wardrobeUnlocks],
      saveSchema: game.pendingSave?.schemaVersion,
    };
  });
  assert(restored.cash === 7777 && restored.health === 63 && restored.armor === 42, 'Economy or player stats did not restore.');
  assert(restored.mode === 'vehicle' && restored.vehicle, 'Saved vehicle state did not restore.');
  assert(restored.completed === 1 && restored.ammo === 7 && restored.reserve === 31, 'Career or weapon state did not restore.');
  assert(restored.appearance.top === 'punk-wave' && restored.appearance.outer === 'orbit-harness' && restored.appearance.accessory === 'visor', 'Wardrobe appearance did not restore from save.');
  assert(restored.colorway === 'aqua' && restored.waypoint && restored.saveSchema === 4, 'Colorway, waypoint, or save schema v4 did not restore.');
  assert(restored.unlocks.includes('outer:orbit-harness') && restored.unlocks.includes('accessory:visor'), 'Wardrobe unlock ownership did not restore.');

  await desktop.page.evaluate(() => window.__VICE_HORIZON__.setPaused(true));
  await desktop.page.click('#race-button');
  await desktop.page.waitForTimeout(150);
  const raceStart = await desktop.page.evaluate(() => {
    const game = window.__VICE_HORIZON__;
    return {
      phase: game.race?.phase,
      checkpoints: game.race?.course.checkpoints.length,
      rivals: game.race?.rivals.length,
      hud: !document.getElementById('race-hud').hidden,
    };
  });
  assert(raceStart.phase === 'countdown' && raceStart.checkpoints === 10, 'Street race did not start with ten checkpoints.');
  assert(raceStart.rivals === 2 && raceStart.hud, 'Street race rivals or HUD did not initialize.');
  const raceFinish = await desktop.page.evaluate(() => {
    const game = window.__VICE_HORIZON__;
    game.setPaused(true);
    game.race.timer = 0;
    game.updateStreetRace(0.02);
    for (const checkpoint of [...game.race.course.checkpoints]) {
      game.playerCar.position.copy(checkpoint);
      game.updateStreetRace(1 / 60);
    }
    return {
      phase: game.race?.phase,
      result: game.race?.result,
      races: game.career.completedRaces,
      wins: game.career.raceWins,
      rivals: game.raceRivals.length,
    };
  });
  assert(raceFinish.phase === 'finished' && raceFinish.result === 'FINISH P1', 'Street race did not finish correctly.');
  assert(raceFinish.races === 1 && raceFinish.wins === 1 && raceFinish.rivals === 0, 'Street race career reward or cleanup failed.');

  const environment = await desktop.page.evaluate(() => {
    const game = window.__VICE_HORIZON__;
    if (game.paused) game.setPaused(false);
    game.environment.setTimeOfDay(23.2);
    game.environment.setWeather('rain');
    game.setWanted(3);
    game.policeActive = true;
    game.refreshPoliceResponse();
    game.spawnPoliceRoadblock();
    return {
      time: game.environment.clockLabel(),
      weather: game.environment.weatherLabel(),
      rain: game.environment.rainBlend,
      police: game.policeCars.filter((car) => car.userData.vehicle.chasing).length,
      roadblocks: game.roadblockCars.length,
      wanted: document.getElementById('wanted-copy').textContent,
    };
  });
  assert(environment.time === '23:12' && environment.weather === '降雨', 'Time or weather preset did not apply.');
  assert(environment.police >= 5 && environment.roadblocks === 2, 'Escalated police response is incomplete.');
  await desktop.page.waitForTimeout(500);
  const environmentSettled = await desktop.page.evaluate(() => ({
    rain: window.__VICE_HORIZON__.environment.rainBlend,
    rainVisible: window.__VICE_HORIZON__.environment.rain.visible,
  }));
  assert(environmentSettled.rain > 0.05 && environmentSettled.rainVisible, 'Rain particles did not activate.');
  await desktop.page.evaluate(() => {
    const game = window.__VICE_HORIZON__;
    game.setWanted(0);
    game.environment.setWeather('clear');
  });

  const vehicleCollision = await desktop.page.evaluate(() => {
    const game = window.__VICE_HORIZON__;
    const car = game.playerCar ?? game.spawnCar;
    game.playerCar = car;
    game.mode = 'vehicle';
    game.player.visible = false;
    car.userData.vehicle.occupied = true;
    car.userData.vehicle.isPlayer = true;
    const config = car.userData.vehicle.config;
    let testPose = null;

    const pointInPolygon = (x, z, polygon) => {
      let inside = false;
      for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i, i += 1) {
        const [xi, zi] = polygon[i];
        const [xj, zj] = polygon[j];
        if (((zi > z) !== (zj > z)) && (x < (xj - xi) * (z - zi) / ((zj - zi) || 1e-9) + xi)) inside = !inside;
      }
      return inside;
    };

    for (const collider of game.city.colliders) {
      const polygon = collider.polygon;
      if (!polygon || collider.maxX - collider.minX < 8 || collider.maxZ - collider.minZ < 8) continue;
      for (let i = 0; i < polygon.length; i += 1) {
        const a = polygon[i];
        const b = polygon[(i + 1) % polygon.length];
        const dx = b[0] - a[0];
        const dz = b[1] - a[1];
        const length = Math.hypot(dx, dz);
        if (length < 7) continue;
        let normalX = dz / length;
        let normalZ = -dx / length;
        const midX = (a[0] + b[0]) * 0.5;
        const midZ = (a[1] + b[1]) * 0.5;
        if (pointInPolygon(midX + normalX * 3, midZ + normalZ * 3, polygon)) {
          normalX = -normalX;
          normalZ = -normalZ;
        }
        const x = midX + normalX * (config.length * 0.5 + 1.25);
        const z = midZ + normalZ * (config.length * 0.5 + 1.25);
        const yaw = Math.atan2(-normalX, -normalZ);
        if (!game.vehicleWorldOverlaps(car, x, z, yaw)) {
          testPose = { x, z, yaw };
          break;
        }
      }
      if (testPose) break;
    }

    const approachPose = testPose ?? {
      x: game.city.spawnCar.x,
      z: game.city.spawnCar.z,
      yaw: game.city.spawnYaw,
    };
    car.userData.lastWorldSafePose = approachPose;
    car.position.set(approachPose.x, game.city.getGroundHeight(approachPose.x, approachPose.z), approachPose.z);
    car.rotation.y = approachPose.yaw;
    let wallEmbedded = false;
    for (let frame = 0; frame < 10; frame += 1) {
      game.vehicleSpeed = 34;
      game.updateDriving(1 / 60);
      game.updateCamera(1 / 60);
      wallEmbedded ||= game.vehicleWorldOverlaps(car);
    }

    const building = game.city.colliders.find((collider) => collider.polygon
      && collider.maxX - collider.minX > 12
      && collider.maxZ - collider.minZ > 12);
    const centerX = building.polygon.reduce((sum, point) => sum + point[0], 0) / building.polygon.length;
    const centerZ = building.polygon.reduce((sum, point) => sum + point[1], 0) / building.polygon.length;
    car.position.set(centerX, game.city.getGroundHeight(centerX, centerZ), centerZ);
    car.rotation.y = 0;
    game.vehicleSpeed = 0;
    const embeddedBeforeRecovery = game.vehicleWorldOverlaps(car);
    game.updateDriving(1 / 60);
    game.updateCamera(1 / 60);
    const embeddedAfterRecovery = game.vehicleWorldOverlaps(car);
    const cameraInBuilding = game.city.colliders.some((collider) => {
      if (game.camera.position.y >= (collider.height ?? 0)) return false;
      if (collider.polygon) return pointInPolygon(game.camera.position.x, game.camera.position.z, collider.polygon);
      return game.camera.position.x > collider.minX && game.camera.position.x < collider.maxX
        && game.camera.position.z > collider.minZ && game.camera.position.z < collider.maxZ;
    });
    return {
      hasClearWallApproach: Boolean(testPose),
      wallEmbedded,
      embeddedBeforeRecovery,
      embeddedAfterRecovery,
      cameraInBuilding,
      recoveries: car.userData.worldCollisionRecoveries ?? 0,
    };
  });
  assert(vehicleCollision.hasClearWallApproach && !vehicleCollision.wallEmbedded, 'High-speed vehicle collision left the car inside a building.');
  assert(vehicleCollision.embeddedBeforeRecovery && !vehicleCollision.embeddedAfterRecovery, 'Embedded vehicle recovery failed.');
  assert(vehicleCollision.recoveries >= 1 && !vehicleCollision.cameraInBuilding, 'Collision recovery left the chase camera inside geometry.');
  assert(desktop.errors.length === 0, `Desktop console errors: ${desktop.errors.join(' | ')}`);
  await desktop.context.close();

  const mobile = await openGame(browser, {
    context: {
      viewport: { width: 844, height: 390 },
      screen: { width: 844, height: 390 },
      isMobile: true,
      hasTouch: true,
      deviceScaleFactor: 3,
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
    },
  });
  await mobile.page.tap('#start-button');
  await mobile.page.waitForTimeout(500);
  const mobileState = await mobile.page.evaluate(() => {
    const game = window.__VICE_HORIZON__;
    game.toggleWeapon();
    const targetSize = (id) => {
      const rect = document.getElementById(id).getBoundingClientRect();
      return { width: rect.width, height: rect.height };
    };
    return {
      quality: game.quality,
      bloom: game.bloomPass.enabled,
      basePixelRatio: game.basePixelRatio,
      touchMode: game.touchMode,
      touchUi: getComputedStyle(document.querySelector('.touch-ui')).display,
      moveVisible: getComputedStyle(document.getElementById('touch-stick')).display !== 'none',
      actionVisible: getComputedStyle(document.getElementById('touch-action')).display !== 'none',
      crouchVisible: getComputedStyle(document.getElementById('touch-crouch')).display !== 'none',
      canvas: [game.renderer.domElement.width, game.renderer.domElement.height],
      mapCompact: document.getElementById('map-wrap').classList.contains('compact'),
      mapWidth: document.getElementById('map-wrap').getBoundingClientRect().width,
      mapToggleVisible: getComputedStyle(document.getElementById('map-toggle')).display !== 'none',
      qualityStatus: document.getElementById('quality-status')?.textContent ?? '',
      wardrobeLabel: document.getElementById('wardrobe-button').textContent,
      mapButtonSize: targetSize('map-button'),
      mapToggleSize: targetSize('map-toggle'),
      crouchSize: targetSize('touch-crouch'),
      reticle: getComputedStyle(document.querySelector('.reticle')).display,
      weaponHud: getComputedStyle(document.getElementById('weapon-hud')).display,
      weaponButton: document.getElementById('touch-weapon').textContent,
    };
  });
  assert(mobileState.quality === 'cinematic' && mobileState.bloom, 'Mobile did not default to cinematic quality.');
  assert(mobileState.basePixelRatio >= 2, `Mobile supersampling regressed to ${mobileState.basePixelRatio}.`);
  assert(mobileState.touchMode && mobileState.touchUi !== 'none', 'Mobile touch UI did not activate.');
  assert(mobileState.moveVisible && mobileState.actionVisible && mobileState.crouchVisible, 'Required mobile controls are hidden.');
  assert(mobileState.canvas[0] >= 1800, `Mobile canvas is unexpectedly small: ${mobileState.canvas.join('x')}`);
  assert(mobileState.mapCompact && mobileState.mapWidth <= 96 && mobileState.mapToggleVisible, 'Mobile minimap did not start compact.');
  assert(/MSAA/.test(mobileState.qualityStatus), 'Quality settings did not expose renderer details.');
  assert(mobileState.wardrobeLabel === '衣橱', 'Touch UI still exposes desktop keyboard labels.');
  assert(mobileState.mapButtonSize.height >= 44 && mobileState.mapToggleSize.height >= 44 && mobileState.crouchSize.height >= 44, 'Touch targets remain below 44px.');
  assert(mobileState.reticle !== 'none' && mobileState.weaponHud === 'none' && /\d/.test(mobileState.weaponButton), 'Mobile aiming reticle or compact ammo HUD failed.');
  await mobile.page.tap('#map-toggle');
  await mobile.page.waitForSelector('#world-map-screen:not([hidden])', { timeout: 5000 });
  const expandedMap = await mobile.page.evaluate(() => ({
    mapMode: window.__VICE_HORIZON__.mapMode,
    visible: !document.getElementById('world-map-screen').hidden,
    canvasWidth: document.getElementById('world-map-canvas').getBoundingClientRect().width,
  }));
  assert(expandedMap.mapMode && expandedMap.visible && expandedMap.canvasWidth > 200, 'Mobile full map did not open on demand.');
  await mobile.page.tap('#world-map-close');
  await mobile.page.waitForTimeout(120);
  await mobile.page.tap('#touch-crouch');
  await mobile.page.waitForTimeout(80);
  const coverState = await mobile.page.evaluate(() => {
    const game = window.__VICE_HORIZON__;
    const boxes = game.city.colliders.filter((candidate) => candidate.maxX - candidate.minX > 3 && candidate.maxZ - candidate.minZ > 3);
    for (const box of boxes.slice(0, 20)) {
      const z = (box.minZ + box.maxZ) / 2;
      game.player.position.set(box.minX - 0.72, game.city.getGroundHeight(box.minX - 0.72, z), z);
      game.updateCoverState();
      if (game.inCover) break;
    }
    return {
      crouching: game.crouching,
      inCover: game.inCover,
      indicator: !document.getElementById('cover-state').hidden,
    };
  });
  assert(coverState.crouching && coverState.inCover && coverState.indicator, 'Mobile crouch or cover state failed.');
  assert(mobile.errors.length === 0, `Mobile console errors: ${mobile.errors.join(' | ')}`);
  await mobile.context.close();

  const offline = await openGame(browser, {
    context: {
      viewport: { width: 844, height: 390 },
      screen: { width: 844, height: 390 },
      isMobile: true,
      hasTouch: true,
      deviceScaleFactor: 2,
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
    },
  });
  await offline.page.tap('#start-button');
  await offline.page.waitForTimeout(2200);
  const offlineCaches = await offline.page.evaluate(async () => {
    if ('serviceWorker' in navigator) await navigator.serviceWorker.ready;
    return 'caches' in window ? caches.keys() : [];
  });
  assert(offlineCaches.includes('vice-horizon-v13'), 'Offline cache version is out of sync with the service worker.');
  await offline.context.setOffline(true);
  await offline.page.reload({ waitUntil: 'domcontentloaded', timeout: 45000 });
  await offline.page.waitForSelector('#loading.gone', { timeout: 45000 });
  const offlineReady = await offline.page.evaluate(() => Boolean(window.__VICE_HORIZON__));
  assert(offlineReady, 'Offline relaunch did not reach the game.');
  assert(offline.errors.length === 0, `Offline console errors: ${offline.errors.join(' | ')}`);
  await offline.context.close();

  console.log(JSON.stringify({ ok: true, titleState, baseline, arrowBefore, arrowAfter, pauseAudit, wardrobeBackToPause, poseState, wardrobeState, wardrobeClosed, restored, raceStart, raceFinish, environment, environmentSettled, vehicleCollision, mapState, mobileState, coverState, offlineCaches, offlineReady }, null, 2));
} finally {
  await browser?.close().catch(() => {});
  preview.kill('SIGTERM');
}
