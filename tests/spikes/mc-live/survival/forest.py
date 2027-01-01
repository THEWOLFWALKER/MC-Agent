"""Prepare only the declarative forest preset for a fresh Java 26.1 world.

This does not run a server, open a connection, edit an existing world or log
its seed. The two files are created exclusively, never patched in place.
"""
import hashlib
import io
import json
import sys
from pathlib import Path
from zipfile import ZipFile


def digest(data):
    return hashlib.sha256(data).hexdigest()


def canonical(value):
    return (json.dumps(value, separators=(',', ':'), sort_keys=True) + '\n').encode()


def changes(old, new, prefix=''):
    if isinstance(old, dict) and isinstance(new, dict) and old.keys() == new.keys():
        return [diff for k in old for diff in changes(old[k], new[k], prefix + '/' + k)]
    return [] if old == new else [(prefix, old, new)]


def make_preset(server):
    jar = server.read_bytes()
    if digest(jar) != '98ab064389a8b34d48ac3d4c5ed858dd9433d0dfd1a12e1cbbda916448d92994':
        raise ValueError('wrong bundled server')
    with ZipFile(io.BytesIO(jar)) as outer:
        data = outer.read('META-INF/versions/26.1/server-26.1.jar')
    if digest(data) != 'a7fed6f7d88379349e35ae0c6e9881d4484605132f6f620376a3868eea6cce52':
        raise ValueError('wrong inner server')
    with ZipFile(io.BytesIO(data)) as inner:
        packs = json.loads(inner.read('version.json'))['pack_version']
        if (packs['data_major'], packs['data_minor']) != (101, 1):
            raise ValueError('data version')
        original = inner.read('data/minecraft/worldgen/world_preset/single_biome_surface.json')
    preset = json.loads(original)
    preset['dimensions']['minecraft:overworld']['generator']['biome_source']['biome'] = 'minecraft:forest'
    delta = changes(json.loads(original), preset)
    if delta != [('/dimensions/minecraft:overworld/generator/biome_source/biome', 'minecraft:plains', 'minecraft:forest')]:
        raise ValueError('preset drift')
    meta = {'pack': {'description': 'FEC forest generation only', 'min_format': [101, 1], 'max_format': [101, 1]}}
    print('original-canonical', digest(canonical(json.loads(original))))
    print('delta', json.dumps(delta))
    return {'pack.mcmeta': canonical(meta), 'data/fec/worldgen/world_preset/forest.json': canonical(preset)}


if __name__ == '__main__':
    files = make_preset(Path(sys.argv[1]))
    for name, data in files.items():
        print(name, digest(data))
    if len(sys.argv) == 3 and sys.argv[2] == '--initialize':
        world = Path('lab-survival-261')
        world.mkdir(mode=0o700)
        for name, data in files.items():
            path = world / 'datapacks' / 'fec-forest' / name
            path.parent.mkdir(parents=True, exist_ok=True)
            with path.open('xb') as file:
                file.write(data)
