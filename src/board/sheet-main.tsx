import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import "@fontsource/kalam/400.css";
import "./fonts/excalifont.css";
import "katex/dist/katex.min.css";
import "../lib/theme.css";
import "./board.css";
import { createRoot } from "react-dom/client";
import { Sheet } from "./Sheet";

document.documentElement.setAttribute("data-theme", "light");
createRoot(document.getElementById("root")!).render(<Sheet />);
