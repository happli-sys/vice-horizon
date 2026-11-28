const MAX_UPGRADE_LEVEL = 3;

function clampLevel(value) {
  return Math.max(0, Math.min(MAX_UPGRADE_LEVEL, Math.floor(Number(value) || 0)));
}

export class CareerSystem {
  constructor(data = null) {
    this.level = 1;
    this.xp = 0;
    this.completedContracts = 0;
    this.failedContracts = 0;
    this.completedRaces = 0;
    this.raceWins = 0;
    this.bestRaceTime = 0;
    this.totalEarned = 0;
    this.totalSpent = 0;
    this.upgrades = { engine: 0, tires: 0, brakes: 0 };
    if (data) this.hydrate(data);
  }

  hydrate(data = {}) {
    this.level = Math.max(1, Math.floor(Number(data.level) || 1));
    this.xp = Math.max(0, Math.floor(Number(data.xp) || 0));
    this.completedContracts = Math.max(0, Math.floor(Number(data.completedContracts) || 0));
    this.failedContracts = Math.max(0, Math.floor(Number(data.failedContracts) || 0));
    this.completedRaces = Math.max(0, Math.floor(Number(data.completedRaces) || 0));
    this.raceWins = Math.max(0, Math.floor(Number(data.raceWins) || 0));
    this.bestRaceTime = Math.max(0, Number(data.bestRaceTime) || 0);
    this.totalEarned = Math.max(0, Math.floor(Number(data.totalEarned) || 0));
    this.totalSpent = Math.max(0, Math.floor(Number(data.totalSpent) || 0));
    this.upgrades = {
      engine: clampLevel(data.upgrades?.engine),
      tires: clampLevel(data.upgrades?.tires),
      brakes: clampLevel(data.upgrades?.brakes),
    };
    return this;
  }

  snapshot() {
    return {
      level: this.level,
      xp: this.xp,
      completedContracts: this.completedContracts,
      failedContracts: this.failedContracts,
      completedRaces: this.completedRaces,
      raceWins: this.raceWins,
      bestRaceTime: this.bestRaceTime,
      totalEarned: this.totalEarned,
      totalSpent: this.totalSpent,
      upgrades: { ...this.upgrades },
    };
  }

  xpForNextLevel() {
    return 900 + (this.level - 1) * 650;
  }

  addXp(amount) {
    this.xp += Math.max(0, Math.floor(amount));
    let leveledUp = false;
    while (this.xp >= this.xpForNextLevel()) {
      this.xp -= this.xpForNextLevel();
      this.level += 1;
      leveledUp = true;
    }
    return leveledUp;
  }

  recordContractCompleted(reward) {
    this.completedContracts += 1;
    this.totalEarned += Math.max(0, Math.round(reward));
    const leveledUp = this.addXp(110 + Math.round(Math.max(0, reward) / 24));
    return { leveledUp, nextLevelXp: this.xpForNextLevel() };
  }

  recordContractFailed() {
    this.failedContracts += 1;
    this.addXp(18);
  }

  recordRace(reward, time, won) {
    this.completedRaces += 1;
    this.totalEarned += Math.max(0, Math.round(reward));
    if (won) this.raceWins += 1;
    if (time > 0 && (!this.bestRaceTime || time < this.bestRaceTime)) this.bestRaceTime = time;
    const leveledUp = this.addXp(won ? 220 : 95);
    return { leveledUp };
  }

  recordSpending(amount) {
    this.totalSpent += Math.max(0, Math.round(amount));
  }

  upgradeCost(type) {
    const level = this.upgrades[type] ?? 0;
    const base = type === 'engine' ? 2100 : type === 'tires' ? 1600 : 1400;
    return base + level * 850;
  }

  purchaseUpgrade(type) {
    if (!(type in this.upgrades) || this.upgrades[type] >= MAX_UPGRADE_LEVEL) return 0;
    const cost = this.upgradeCost(type);
    this.upgrades[type] += 1;
    this.recordSpending(cost);
    return cost;
  }

  stats() {
    return {
      driving: {
        acceleration: 1 + this.upgrades.engine * 0.06,
        maxSpeed: 1 + this.upgrades.engine * 0.035,
        handling: 1 + this.upgrades.tires * 0.055,
        braking: 1 + this.upgrades.brakes * 0.09,
      },
    };
  }
}
