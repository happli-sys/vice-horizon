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
  assert(baseline.quality === 'cinematic', `Desktop default quality was ${baseline.quality}.`);
  assert(baseline.bloom, 'Desktop cinematic quality did not enable Bloom.');
  assert(baseline.pipeline && baseline.msaa >= 4, 'Desktop HDR/MSAA render pipeline is incomplete.');
  assert(baseline.cloudCover >= 0.2, 'Atmospheric sky state is missing.');
  assert(baseline.vehicles >= 90, 'Vehicle baseline is incomplete.');
  assert(baseline.pedestrians >= 130, 'Pedestrian baseline is incomplete.');
  assert(baseline.crossings >= 10 && baseline.trafficSignals >= 12, 'Dynamic traffic system is incomplete.');
  assert(baseline.weather === 'clear', 'Default weather changed unexpectedly.');
  assert(baseline.playerModular && baseline.playerOutfit, 'The modular protagonist failed to initialize.');
  assert(baseline.npcsModular, 'One or more pedestrians still use the legacy character rig.');
  assert(baseline.roadObstacles === 0, `${baseline.roadObstacles} static props still block the drivable street network.`);
  assert(baseline.limits.sedan === 15 && baseline.limits.truck === 30 && baseline.limits.motorcycle === 10, 'Vehicle durability limits changed unexpectedly.');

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

  await desktop.page.keyboard.press('o');
  await desktop.page.waitForSelector('#wardrobe-screen:not([hidden])', { timeout: 5000 });
  await desktop.page.click('[data-outfit="punk-wave"]');
  await desktop.page.waitForFunction(() => window.__VICE_HORIZON__.playerOutfitId === 'punk-wave');
  await desktop.page.click('[data-colorway="aqua"]');
  await desktop.page.waitForTimeout(120);
  const wardrobeState = await desktop.page.evaluate(() => {
    const game = window.__VICE_HORIZON__;
    return {
      active: game.wardrobeMode,
      outfit: game.playerOutfitId,
      rigOutfit: game.player.userData.rig.outfitId,
      colorway: game.player.userData.rig.colorwayId,
      cards: document.querySelectorAll('.wardrobe-card').length,
      selected: document.querySelector('.wardrobe-card.selected')?.dataset.outfit,
    };
  });
  assert(wardrobeState.active && wardrobeState.outfit === 'punk-wave' && wardrobeState.rigOutfit === 'punk-wave', 'Wardrobe outfit swap failed.');
  assert(wardrobeState.colorway === 'aqua' && wardrobeState.cards >= 6 && wardrobeState.selected === 'punk-wave', 'Wardrobe UI or colorway state failed.');
  await desktop.page.click('#wardrobe-close');
  await desktop.page.waitForTimeout(150);
  const wardrobeClosed = await desktop.page.evaluate(() => ({
    hidden: document.getElementById('wardrobe-screen').hidden,
    paused: window.__VICE_HORIZON__.paused,
  }));
  assert(wardrobeClosed.hidden && !wardrobeClosed.paused, 'Wardrobe did not return to gameplay cleanly.');

  await desktop.page.evaluate(async () => {
    const game = window.__VICE_HORIZON__;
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
    };
  });
  assert(restored.cash === 7777 && restored.health === 63 && restored.armor === 42, 'Economy or player stats did not restore.');
  assert(restored.mode === 'vehicle' && restored.vehicle, 'Saved vehicle state did not restore.');
  assert(restored.completed === 1 && restored.ammo === 7 && restored.reserve === 31, 'Career or weapon state did not restore.');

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
    };
  });
  assert(mobileState.quality === 'cinematic' && mobileState.bloom, 'Mobile did not default to cinematic quality.');
  assert(mobileState.basePixelRatio >= 2, `Mobile supersampling regressed to ${mobileState.basePixelRatio}.`);
  assert(mobileState.touchMode && mobileState.touchUi !== 'none', 'Mobile touch UI did not activate.');
  assert(mobileState.moveVisible && mobileState.actionVisible && mobileState.crouchVisible, 'Required mobile controls are hidden.');
  assert(mobileState.canvas[0] >= 1800, `Mobile canvas is unexpectedly small: ${mobileState.canvas.join('x')}`);
  assert(mobileState.mapCompact && mobileState.mapWidth <= 96 && mobileState.mapToggleVisible, 'Mobile minimap did not start compact.');
  assert(/MSAA/.test(mobileState.qualityStatus), 'Quality settings did not expose renderer details.');
  await mobile.page.tap('#map-toggle');
  await mobile.page.waitForTimeout(120);
  const expandedMap = await mobile.page.evaluate(() => ({
    compact: document.getElementById('map-wrap').classList.contains('compact'),
    width: document.getElementById('map-wrap').getBoundingClientRect().width,
  }));
  assert(!expandedMap.compact && expandedMap.width > 100, 'Mobile minimap did not expand on demand.');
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
  await offline.page.evaluate(async () => {
    if ('serviceWorker' in navigator) await navigator.serviceWorker.ready;
  });
  await offline.context.setOffline(true);
  await offline.page.reload({ waitUntil: 'domcontentloaded', timeout: 45000 });
  await offline.page.waitForSelector('#loading.gone', { timeout: 45000 });
  const offlineReady = await offline.page.evaluate(() => Boolean(window.__VICE_HORIZON__));
  assert(offlineReady, 'Offline relaunch did not reach the game.');
  assert(offline.errors.length === 0, `Offline console errors: ${offline.errors.join(' | ')}`);
  await offline.context.close();

  console.log(JSON.stringify({ ok: true, baseline, poseState, wardrobeState, wardrobeClosed, restored, raceStart, raceFinish, environment, environmentSettled, mobileState, coverState, offlineReady }, null, 2));
} finally {
  await browser?.close().catch(() => {});
  preview.kill('SIGTERM');
}
