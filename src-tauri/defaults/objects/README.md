# Your 3D objects

Maven draws its explanations as cozy isometric scenes. It already knows about
150 objects (below). The lesson only names them (`"obj": "rocket"`), so drawing
costs the AI one word, not a drawing.

Add your own here: one `.json` file per object, named after it
(`coffee-machine.json` becomes the object `coffee-machine`). Maven reads this
folder when it starts and again before every lesson, adds your objects to the
library, and tells the AI their names. A file that can't be read is skipped,
so nothing you put here can break a lesson. Files starting with `_` are
ignored (like `_example.json`): copy it to a real name to try it.

## Quickest: restyle a built-in

```json
{ "like": "server", "main": "pink", "icon": "heart", "aliases": ["dating app"] }
```

`icon` is any [Lucide](https://lucide.dev/icons) icon name.

## Build one from parts

```json
{
  "aliases": ["espresso machine", "coffee maker"],
  "main": "red",
  "icon": "coffee",
  "parts": [
    { "k": "box", "at": [0, -0.15, 0], "s": [1.1, 0.8, 1.25], "c": "$main", "round": 0.12, "bevel": 0.05,
      "decals": [{ "face": "y+", "rect": [0.18, 0.12, 0.64, 0.22], "c": "charcoal", "round": 0.3 }] },
    { "k": "cyl", "at": [0.05, 0.45, 0], "r": 0.2, "h": 0.3, "c": "white", "top": "brown" }
  ]
}
```

Units are floor tiles; `z` is up; `at` is the centre of a part's base. A
service block is 1.6 x 1.6 x 0.9.

| part `k` | what it takes |
|---|---|
| `box` | `s` [width, depth, height], `round` (corner radius), `bevel` (soft top edge), `edges`, `decals` |
| `cyl` | `r`, `h`, `rt` (top radius; 0 = cone), `bevel`, `top` (lid colour) |
| `sphere`, `dome` | `r` |
| `pyr`, `roof`, `wedge` | `s`; roof and wedge take `axis` "x" or "y" |
| `hex` | `r`, `h` |
| `tile` | `s` (a flat shape on the floor), `dash` |
| `ring` | `r`, `w`, `tilt`, `spin`, `dash` (an orbit or a planet's ring) |
| `rod` | `pts` [[x,y,z], ...], `w` (a pole, cable, antenna) |
| `pawn` | a small person; `r` scales it |
| `sprite` | `shape`: flame, puff, star, bolt, heart, drop, leaf, check, cross, bang, note, wave, sparkle, pin, moon |
| `poly` | `verts` and `faces` for any other convex shape |

Every part also takes `c` (colour), `op` (opacity), `q` (quarter turns) and
`on` (the index of a part it lies on, so it is painted after it).

Colours: blue, sky, yellow, gold, orange, red, rose, pink, violet, green,
mint, teal, lime, cream, white, paper, gray, slate, steel, charcoal, black,
brown, wood, brick, glass, grass, leaf, pine, water, sand, fire, skin, or any
`#hex`. `$main` (and `$alt`, `$accent`) follow the object's colour, which a
lesson can change per scene.

Decals sit on a box face (`x+`, `x-`, `y+`, `y-`, `top`, `sides`, `front`):
`rect` [u, v, width, height] in 0..1 of the face, `grid` [cols, rows] with
`gap`, `circ` for round ones, `pts` for a polygon, `ol` for an outline.

Object options: `main`, `alt`, `accent`, `icon` (printed on the object or its
label), `face` ("label" prints the name on the object like a service block,
"icon" prints only the icon), `float` (hover height), `aliases`.

## Built in

- **services**: server, api, dns, loadbalancer, proxy, gateway, worker, function, auth, cdn, search, scheduler, monitoring, ai, bot, mailserver, vpn, payment, notification, pod, registry, ci, storage, hash, shard
- **data**: database, nosql, cache, warehouse, queue, rows, stack, blockchain, packet, file, folder
- **devices**: laptop, desktop, terminal, phone
- **network**: router, switch, dish, tower
- **hardware**: harddrive, rack, datacenter, servers, chip, gpu, battery
- **security**: malware, evil, firewallnode, firewall, lock, key, shield, safe, cookie, certificate, bug, bomb
- **people**: person, attacker, crowd
- **places**: house, building, skyscraper, bank, store, factory, hospital, school, castle, lighthouse, windmill, tent
- **energy**: windturbine, solarpanel
- **transport**: rocket, satellite, car, truck, bus, train, plane, boat, drone, container
- **money**: coin, card, wallet, chest, trophy
- **nature**: tree, pine, bush, mountain, volcano, rock, pond, cloud, globe, plant
- **space and science**: planet, moon, sun, atom, flask, magnet
- **ideas**: lightbulb, idea, robot, brain, puzzle, target, chart, scale
- **things**: box, crate, cart, clock, hourglass, calendar, bell, mail, book, cup, gear, lamp, traffic, cone, sign, flag, pin, desk, sofa, bed, campfire, heart, star, bolt, check, cross, warning
- **shapes**: block, slab, cylinder, ball, pyramid, platform, arrowblock

Most also answer to everyday names (db, postgres, redis, users, hacker,
office, internet, k8s, …). Any other name still draws: a rounded block with a
matching icon.
