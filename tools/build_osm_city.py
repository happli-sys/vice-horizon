import json
import math
import os

SOURCE = '/tmp/southbeach-osm.json'
OUT = os.path.join(os.path.dirname(__file__), '..', 'public', 'data', 'south-beach-osm.json')
CENTER_LON = -80.13575
CENTER_LAT = 25.78425
ROAD_KINDS = {
    'trunk': 25.0,
    'trunk_link': 17.0,
    'primary': 21.0,
    'secondary': 17.0,
    'tertiary': 14.5,
    'residential': 10.5,
    'living_street': 8.5,
    'unclassified': 9.5,
    'service': 6.5,
}
ROAD_CLASS = {
    'trunk': 5,
    'trunk_link': 4,
    'primary': 5,
    'secondary': 4,
    'tertiary': 3,
    'residential': 2,
    'living_street': 2,
    'unclassified': 2,
    'service': 1,
}


def project(lon, lat):
    x = (lon - CENTER_LON) * math.cos(math.radians(CENTER_LAT)) * 111320.0
    z = -(lat - CENTER_LAT) * 111320.0
    return [round(x, 2), round(z, 2)]


def simplify(points, tolerance=1.15):
    if len(points) <= 3:
        return points
    result = [points[0]]
    for point in points[1:-1]:
        dx = point[0] - result[-1][0]
        dz = point[1] - result[-1][1]
        if dx * dx + dz * dz >= tolerance * tolerance:
            result.append(point)
    if result[-1] != points[-1]:
        result.append(points[-1])
    return result


def polygon_area(points):
    area = 0.0
    for i, point in enumerate(points):
        nxt = points[(i + 1) % len(points)]
        area += point[0] * nxt[1] - nxt[0] * point[1]
    return area * 0.5


def parse_height(tags, seed):
    raw_height = tags.get('height')
    if raw_height:
        try:
            return max(3.0, min(110.0, float(str(raw_height).replace('m', '').strip())))
        except ValueError:
            pass
    levels = tags.get('building:levels')
    if levels:
        try:
            return max(3.0, min(110.0, float(levels) * 3.15 + 1.0))
        except ValueError:
            pass
    kind = (tags.get('building') or '').lower()
    tourism = (tags.get('tourism') or '').lower()
    amenity = (tags.get('amenity') or '').lower()
    if tourism == 'hotel' or kind == 'hotel':
        return 18.0 + (seed % 17) * 1.6
    if kind in {'apartments', 'residential'}:
        return 16.0 + (seed % 21) * 1.7
    if kind in {'commercial', 'office'}:
        return 9.0 + (seed % 12) * 1.3
    if kind in {'retail', 'supermarket', 'mall'}:
        return 5.0 + (seed % 5) * 0.7
    if kind in {'house', 'detached', 'garage', 'garages'}:
        return 3.6 + (seed % 5) * 0.8
    if amenity in {'exhibition_centre', 'conference_centre'}:
        return 18.0
    return 7.0 + (seed % 13) * 1.25


def main():
    data = json.load(open(SOURCE, encoding='utf-8'))
    nodes = {}
    for element in data['elements']:
        if element['type'] == 'node' and 'lon' in element:
            nodes[element['id']] = project(element['lon'], element['lat'])

    buildings = []
    roads = []
    parks = []
    waters = []
    sourced_names = {}

    for element in data['elements']:
        if element['type'] != 'way':
            continue
        tags = element.get('tags', {})
        points = [nodes[node] for node in element.get('nodes', []) if node in nodes]
        if len(points) < 2:
            continue
        closed = element.get('nodes') and element['nodes'][0] == element['nodes'][-1]
        if closed and len(points) > 3:
            points = simplify(points[:-1] + [points[0]], 0.7)

        if 'building' in tags and len(points) >= 4:
            footprint = points[:-1] if points[0] == points[-1] else points
            if len(footprint) < 3 or abs(polygon_area(footprint)) < 8.0:
                continue
            seed = int(element['id']) % 100000
            name = tags.get('name') or tags.get('building:name') or ''
            building = {
                'id': element['id'],
                'p': footprint,
                'h': round(parse_height(tags, seed), 2),
                't': tags.get('building') or 'yes',
                'n': name,
            }
            if tags.get('tourism'):
                building['u'] = tags['tourism']
            if tags.get('amenity'):
                building['a'] = tags['amenity']
            if tags.get('building:levels'):
                building['l'] = tags.get('building:levels')
            if name:
                sourced_names[name] = building
            buildings.append(building)
            continue

        highway = tags.get('highway')
        if highway in ROAD_KINDS:
            width = ROAD_KINDS[highway]
            raw_width = tags.get('width')
            if raw_width:
                try:
                    width = max(4.5, min(32.0, float(str(raw_width).replace('m', '').strip())))
                except ValueError:
                    pass
            roads.append({
                'id': element['id'],
                'p': simplify(points, 0.8),
                'w': round(width, 1),
                'k': highway,
                'c': ROAD_CLASS[highway],
                'n': tags.get('name') or '',
            })
            continue

        if tags.get('leisure') == 'park' and len(points) >= 4:
            parks.append({
                'id': element['id'],
                'p': points[:-1] if points[0] == points[-1] else points,
                'n': tags.get('name') or 'City Park',
            })
            continue

        if tags.get('natural') == 'water' and len(points) >= 4:
            waters.append({
                'id': element['id'],
                'p': points[:-1] if points[0] == points[-1] else points,
            })

    payload = {
        'meta': {
            'title': 'South Beach, Miami Beach',
            'source': 'OpenStreetMap contributors',
            'license': 'ODbL 1.0',
            'copyright': 'https://www.openstreetmap.org/copyright',
            'timestamp': data['osm3s']['timestamp_osm_base'],
            'center': [CENTER_LON, CENTER_LAT],
            'projection': 'local equirectangular meters; +x east, +z south',
            'bounds': [-980.5, 926.1, -1420.9, 1076.2],
        },
        'buildings': buildings,
        'roads': roads,
        'parks': parks,
        'waters': waters,
    }
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, 'w', encoding='utf-8') as handle:
        json.dump(payload, handle, separators=(',', ':'))
    print('buildings', len(buildings), 'roads', len(roads), 'parks', len(parks), 'waters', len(waters), 'bytes', os.path.getsize(OUT))
    for key in ['Colony', 'Cardozo', 'Loews', 'Lincoln Theatre', 'Flamingo Park', 'Lummus Park']:
        matches = [(name, b['p'][0]) for name, b in sourced_names.items() if key.lower() in name.lower()]
        print(key, matches[:4])


if __name__ == '__main__':
    main()
