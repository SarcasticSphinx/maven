// Hard cases for the visual check: labels at the edges, long words, many
// parts at once. Each is a lesson (a list of steps) as the model sends it.
// Add a case here when a drawing bug is found by hand, so it stays fixed.

type Step = Record<string, unknown>;

export const EXTRA: Record<string, Step[]> = {
  // seen bug: a flow label at the right end of the picture was cut off
  "edge-labels": [
    {
      say: "A fan blowing air backward.",
      board: [
        {
          type: "diagram", id: "fan", text: "a propeller pushes air back", view: [-4, -2, 6, 2],
          parts: [{ id: "hub", shape: "circle", at: [0, 0], r: 0.4, color: "gray", label: "hub" }, { id: "blade", shape: "rect", at: [0, 0], size: [0.3, 3.6], color: "blue", label: "propeller blade" }],
          flows: [
            { id: "back", pts: [[0.6, 0.8], [3, 0.8], [6, 0.8]], label: "Backward airflow", color: "cyan" },
            { id: "in", pts: [[-4, -0.9], [-1.5, -0.9], [-0.5, -0.9]], label: "Air drawn in from the front", color: "blue" },
          ],
          forces: [
            { id: "push", at: [0, 0], dir: "left", len: 2, label: "Forward thrust on the plane", color: "green" },
            { id: "up", at: [0, 1.8], dir: "up", len: 1, label: "Tip vortex", color: "violet" },
            { id: "down", at: [0, -1.8], dir: "down", len: 1, label: "Blade loading at the root", color: "orange" },
          ],
        },
      ],
    },
  ],
  // the same, built up over several steps: the picture widens as the air arrives
  "edge-labels-growing": [
    { say: "A propeller.", board: [{ type: "diagram", id: "fan", text: "a propeller pushes air back", view: [-2, -2, 2, 2], parts: [{ id: "hub", shape: "circle", at: [0, 0], r: 0.4, color: "gray", label: "hub" }, { id: "blade", shape: "rect", at: [0, 0], size: [0.3, 3.6], color: "blue", label: "propeller blade" }] }] },
    { say: "It throws air backward.", board: [{ type: "diagram", id: "fan", flows: [{ id: "back", pts: [[0.6, 0.8], [3, 0.8], [6, 0.8]], label: "Backward airflow", color: "cyan" }] }] },
    { say: "And pulls the plane forward.", board: [{ type: "diagram", id: "fan", forces: [{ id: "push", at: [0, 0], dir: "left", len: 2, label: "Forward thrust on the plane", color: "green" }] }] },
  ],
  "long-steps": [
    {
      say: "How a compiler works.",
      board: [
        {
          type: "steps", id: "cmp", text: "From source code to machine code",
          stages: [
            { title: "Lexing", text: "characters become tokens like identifiers and numbers", icon: "scan-text" },
            { title: "Parsing", text: "tokens become an abstract syntax tree", icon: "git-fork" },
            { title: "Type checking", text: "every expression gets a type, mismatches are errors", icon: "shield-check" },
            { title: "Optimisation", text: "constant folding, inlining, dead-code elimination", icon: "gauge" },
            { title: "Code generation", text: "instructions for x86-64 or ARM64", icon: "cpu" },
          ],
          active: 2,
        },
      ],
    },
  ],
  "long-structures": [
    {
      say: "Some long cells.",
      board: [
        { type: "structure", id: "a1", kind: "array", text: "words sorted by length", cells: ["a", "tree", "antidisestablishment", "graph", "hashmap"], pointers: { left: 0, right: 4 }, states: { "2": "active" }, notes: { "2": "longest word here" } },
        { type: "structure", id: "q1", kind: "queue", text: "a print queue", cells: ["report.pdf", "photo_of_the_whole_family.jpg", "notes.txt"] },
        { type: "structure", id: "g1", kind: "graph", text: "airports", nodes: [{ id: "DAC", note: "Dhaka" }, { id: "DXB", note: "Dubai" }, { id: "LHR", note: "London Heathrow" }, { id: "JFK", note: "New York" }], edges: [{ from: "DAC", to: "DXB", w: "4h 50m" }, { from: "DXB", to: "LHR", w: "7h 30m" }, { from: "LHR", to: "JFK", w: "8h" }, { from: "DAC", to: "LHR", w: "11h 40m" }] },
      ],
    },
  ],
  "flat-mix": [
    {
      say: "A login, piece by piece.",
      board: [
        { type: "box", id: "c", text: "Browser with a very long name for a box", icon: "laptop", color: "blue" },
        { type: "box", id: "s", text: "Authentication server", shape: "cylinder", color: "green" },
        { type: "arrow", from: "c", to: "s", text: "POST /login with username and password" },
        { type: "write", id: "w", text: "Passwords are hashed with bcrypt before they are compared", color: "red" },
        { type: "formula", id: "f", text: "h = \\operatorname{bcrypt}(p, s)" },
        { type: "table", id: "t", text: "users", rows: [["id", "email", "hash"], ["1", "sam@example.com", "$2b$12$Kix…"], ["2", "ana@example.com", "$2b$12$Q0p…"]] },
      ],
    },
  ],
  "geometry-labels": [
    {
      say: "A thin triangle with long labels.",
      board: [
        { type: "geometry", id: "g", text: "a very thin triangle", points: { A: [0, 0], B: [10, 0], C: [10, 0.6] }, shapes: [{ poly: ["A", "B", "C"], color: "blue" }, { seg: ["A", "B"], label: "the long base" }, { seg: ["B", "C"], label: "short side" }, { angle: ["C", "A", "B"], label: "tiny angle α" }] },
      ],
    },
  ],
};
