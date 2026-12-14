// THE CATERPILLAR'S ART: every frame of every animation, one place.
// underlay.tsx (crawl, rest, wormhole emerge) and portal.tsx (face) draw from it,
// and the caterpillar-viewer mod reads the block between ART-BEGIN and ART-END
// live (it must stay pure JSON: double quotes, no trailing commas, no comments).
//
// Pixels: two per text cell, stacked (half blocks). Each letter is a palette key;
// '.' (or any key not in the palette) is clear.
// palette: g body  l body highlight  d shade/legs  s venom spines  h head  b brow
//          k black (eyes, spots, mouth)  w teeth
// crawl: the frames it cycles while eating (side view, facing right, 8 px tall).
// rest:  the one frame it holds while parked.
// emerge: the wormhole shows the last 15 px of each crawl frame, mirrored.
// face:  inside the wormhole, the head facing you (its own palette).
// crack: entering the wormhole, the screen cracks from its centre first.
//        Each branch is a path of moves from the centre, one text cell each:
//        r l u d, e up-right, q up-left, c down-right, z down-left
//        (drawn - | / \ by the move). It grows over crackTicks (150 ms each),
//        then the hole opens over openTicks; color = crack, tip = its growing
//        end, core = the centre. A branch may repeat another's start (a fork).
// inchworm: the red measuring worm (its own palette: r body, l top, d legs,
//        h head, k eye), side view facing right, 8 px tall. One step: the rear
//        catches up under the arch, then the front reaches forward; after the
//        last frame it has moved `stride` px and frame 0 repeats.
//        Made by .work/inchworm/inchworm.mjs (prints every frame).

export type Art = {
  palette: Record<string, string>
  crawl: string[][]
  rest: string[]
  face: { palette: Record<string, string>; frames: string[][] }
  crack: { color: string; tip: string; core: string; crackTicks: number; openTicks: number; branches: string[] }
  inchworm: { palette: Record<string, string>; stride: number; frames: string[][] }
}

// ART-BEGIN
export const ART: Art = {
  "palette": {
    "g": "#1c7a33",
    "l": "#2fae4c",
    "d": "#0a3315",
    "s": "#39ff14",
    "h": "#1f9a3d",
    "b": "#041a0b",
    "k": "#000000",
    "w": "#d4ffd4"
  },
  "crawl": [
    [
      "s.s.ss.s.ss.s.s..hhhhhhhhh..",
      ".sss..sss..sss..bbbhhhhhbbb.",
      ".lll..lll..lll.hhhkbbhbbkhhh",
      "dggggdggggdgggghhkkkkhkkkkhh",
      "dgkggdgkggdgkgghhkkkkhkkkkhh",
      "dggggdggggdgggghhhkkhhhkkhhh",
      ".ggg..ggg..ggg.hwkwkwkwkwkwh",
      ".d.d.d.d...d.d..hwkwkwkwkwh."
    ],
    [
      "s.s.ss.s.ss.s.s..hhhhhhhhh..",
      ".sss..sss..sss..bbbhhhhhbbb.",
      ".lll..lll..lll.hhhkbbhbbkhhh",
      "dggggdggggdgggghhkkkkhkkkkhh",
      "dgkggdgkggdgkgghhkkkkhkkkkhh",
      "dggggdggggdgggghhhkkhhhkkhhh",
      ".ggg..ggg..ggg.hhwkkkkkkkwhh",
      "d.d...d.d.d.d...hhhhhhhhhhh."
    ]
  ],
  "rest": [
    "s.s.ss.s.ss.s.s..hhhhhhhhh..",
    ".sss..sss..sss..bbbhhhhhbbb.",
    ".lll..lll..lll.hhhkbbhbbkhhh",
    "dggggdggggdgggghhkkkkhkkkkhh",
    "dgkggdgkggdgkgghhkkkkhkkkkhh",
    "dggggdggggdgggghhhkkhhhkkhhh",
    ".ggg..ggg..ggg.hhwkkkkkkkwhh",
    "d.d...d.d.d.d...hhhhhhhhhhh."
  ],
  "face": {
    "palette": {
      "h": "#1f9a3d",
      "b": "#041a0b",
      "k": "#000000",
      "w": "#d4ffd4"
    },
    "frames": [
      [
        "..hhhhhhhhh..",
        ".bbbhhhhhbbb.",
        "hhhkbbhbbkhhh",
        "hhkkkkhkkkkhh",
        "hhkkkkhkkkkhh",
        "hhhkkhhhkkhhh",
        "hwkwkwkwkwkwh",
        ".hwkwkwkwkwh."
      ],
      [
        "..hhhhhhhhh..",
        ".bbbhhhhhbbb.",
        "hhhkbbhbbkhhh",
        "hhkkkkhkkkkhh",
        "hhkkkkhkkkkhh",
        "hhhkkhhhkkhhh",
        "hhwkkkkkkkwhh",
        ".hhhhhhhhhhh."
      ]
    ]
  },
  "crack": {
    "color": "#e0a8ff",
    "tip": "#ffffff",
    "core": "#b14dff",
    "crackTicks": 10,
    "openTicks": 5,
    "branches": [
      "rcrrrrcrrrrdrrcrcrcrrrrcrrrcrrrrcrrcrcrrrdrcrcrccrrrrrrrrrrcrrrdrdrrdrrcrrrercr",
      "rcrrrrcrrrrdrrcrcrcrrrrcrrrcrrrrcrrcrcrrerererrururururrrerreerere",
      "ccrrrcrrrrcrdrcrdrrcrcrdrdldrdrdcrcrrccdrdrcccdrcrrrrrcrcrdrrcdclcc",
      "ccrrrcrrrrcrdrcrdrrcrcrdrdrrrrcrcrrrrrrurrrcrrrrrrcrrrrurrre",
      "zrddccdrrdrddrddddcdcdzlzllllzllzllzllllzzclddldllzllldldddldzd",
      "zrddccdrrdrddrddddcdcdzlzllllzllllllzllzlzllqlllzlqlllllldlllz",
      "lzldllzlzlllllzllzllzlqllllzllllldlllzlllllllzlllllllzllllllllzlldzllzlzlzlllzll",
      "lzldllzlzlllllzllzllzlqllllzllldzlzlllzlldldzzzzlzldzl",
      "llqlllqllqllllulululqqlqllllllllqlllllllllllllllllulllqlulullullqqulullqllzllll",
      "llqlllqllqllllulululqqlqllllllllqllllqquruluuqlulqlquuuque",
      "eeuuueeruuerererrrururururururuurululululuuruuuruquuueurquuu",
      "eeuuueeruuerererrrurururerrrrrerrrrrrrrrreeruruerrer",
      "rererrrerrurrrrrrrururrrerererrrurrrrerrrrrrrrrrrrerrururrurerrereererrrerrrerr",
      "rererrrerrurrrrrrrururrrerrrrrrrrcrrrcrrrrrcrecrrrrrrrrrrr"
    ]
  },
  "inchworm": {
    "palette": {
      "r": "#c62828",
      "l": "#ef5350",
      "d": "#7f0000",
      "h": "#b71c1c",
      "k": "#000000"
    },
    "stride": 8,
    "frames": [
      [
        "..........................",
        "..........................",
        "..........................",
        "..........................",
        "................hh........",
        "llllllllllllllllhkh.......",
        "rrrrrrrrrrrrrrrrhhh.......",
        "dd..........ddd...d......."
      ],
      [
        "..........................",
        "........llllll............",
        "......llrrrrrrll..........",
        ".....lrrr....rrrl.........",
        "....lrr........rhh........",
        "...lrr..........hkh.......",
        "...rr...........hhh.......",
        "...d..............d......."
      ],
      [
        "..........lllll...........",
        ".........lrrrrrl..........",
        "........lrr...rrl.........",
        "........rr.....rr.........",
        ".......lr.......hh........",
        "......lrr.......hkh.......",
        "......rr........hhh.......",
        "......d...........d......."
      ],
      [
        "............lll...........",
        "...........lrrrl..........",
        "..........lrr.rrl.........",
        ".........lrr...rrl........",
        ".........rr.....hh........",
        "........lr......hkh.......",
        "........rr......hhh.......",
        "........d.........d......."
      ],
      [
        ".............llll.........",
        "...........llrrrrll.......",
        "...........rrr..rrr.......",
        "..........lr......rl......",
        ".........lrr......rhh.....",
        "........lrr........hkh....",
        "........rr.........hhh....",
        "........d............d...."
      ],
      [
        "..........................",
        "...............lll........",
        "............lllrrrlll.....",
        "...........lrrrr.rrrrl....",
        ".........llrr.......rrhh..",
        "........lrrr.........rhkh.",
        "........rr............hhh.",
        "........d...............d."
      ]
    ]
  }
}
// ART-END
