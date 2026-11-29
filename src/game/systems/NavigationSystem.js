function distance(a, b) {
  return Math.hypot(b.x - a.x, b.z - a.z);
}

function keyFor(x, z, precision = 0.5) {
  return `${Math.round(x / precision)},${Math.round(z / precision)}`;
}

/**
 * Lightweight road-graph navigation for the OSM-derived street network.
 * The graph is built once and A* is only re-run when the destination changes.
 */
export class NavigationSystem {
  constructor(segments = []) {
    this.segments = segments;
    this.nodes = new Map();
    this.cache = new Map();
    this.buildGraph();
  }

  buildGraph() {
    this.nodes.clear();
    for (const segment of this.segments) {
      const a = { x: segment.a[0], z: segment.a[1] };
      const b = { x: segment.b[0], z: segment.b[1] };
      this.connect(a, b, distance(a, b));
    }
  }

  connect(a, b, cost) {
    const ak = keyFor(a.x, a.z);
    const bk = keyFor(b.x, b.z);
    if (ak === bk) return;
    if (!this.nodes.has(ak)) this.nodes.set(ak, { x: a.x, z: a.z, edges: [] });
    if (!this.nodes.has(bk)) this.nodes.set(bk, { x: b.x, z: b.z, edges: [] });
    this.nodes.get(ak).edges.push({ key: bk, cost });
    this.nodes.get(bk).edges.push({ key: ak, cost });
  }

  nearestNode(point) {
    let bestKey = null;
    let bestDistance = Infinity;
    for (const [key, node] of this.nodes) {
      const d = (node.x - point.x) ** 2 + (node.z - point.z) ** 2;
      if (d < bestDistance) {
        bestDistance = d;
        bestKey = key;
      }
    }
    return bestKey ? { key: bestKey, node: this.nodes.get(bestKey), distance: Math.sqrt(bestDistance) } : null;
  }

  calculate(from, to) {
    if (!from || !to) return [];
    if (!this.nodes.size) return [from, to];
    const start = this.nearestNode(from);
    const goal = this.nearestNode(to);
    if (!start || !goal) return [from, to];
    if (start.key === goal.key) return [from, to];

    const open = new Set([start.key]);
    const cameFrom = new Map();
    const gScore = new Map([[start.key, 0]]);
    const fScore = new Map([[start.key, distance(start.node, goal.node)]]);
    const h = (key) => distance(this.nodes.get(key), goal.node);

    while (open.size) {
      let currentKey = null;
      let currentScore = Infinity;
      for (const key of open) {
        const score = fScore.get(key) ?? Infinity;
        if (score < currentScore) {
          currentScore = score;
          currentKey = key;
        }
      }
      if (!currentKey) break;
      if (currentKey === goal.key) {
        const keys = [currentKey];
        while (cameFrom.has(keys[0])) keys.unshift(cameFrom.get(keys[0]));
        const points = keys.map((key) => {
          const node = this.nodes.get(key);
          return { x: node.x, z: node.z };
        });
        if (distance(from, points[0]) > 0.3) points.unshift({ x: from.x, z: from.z });
        if (distance(points[points.length - 1], to) > 0.3) points.push({ x: to.x, z: to.z });
        return points;
      }

      open.delete(currentKey);
      const current = this.nodes.get(currentKey);
      for (const edge of current.edges) {
        const tentative = (gScore.get(currentKey) ?? Infinity) + edge.cost;
        if (tentative >= (gScore.get(edge.key) ?? Infinity)) continue;
        cameFrom.set(edge.key, currentKey);
        gScore.set(edge.key, tentative);
        fScore.set(edge.key, tentative + h(edge.key));
        open.add(edge.key);
      }
    }
    return [from, to];
  }

  route(from, to, cacheKey = '') {
    if (!from || !to) return [];
    const stableKey = `${cacheKey}|${Math.round(from.x)}:${Math.round(from.z)}|${Math.round(to.x)}:${Math.round(to.z)}`;
    if (this.cache.has(stableKey)) return this.cache.get(stableKey);
    const points = this.calculate(from, to);
    // Keep the cache bounded to the last few destinations.
    if (this.cache.size > 12) this.cache.delete(this.cache.keys().next().value);
    this.cache.set(stableKey, points);
    return points;
  }

  routeLength(points = []) {
    let total = 0;
    for (let i = 1; i < points.length; i += 1) total += distance(points[i - 1], points[i]);
    return total;
  }
}
