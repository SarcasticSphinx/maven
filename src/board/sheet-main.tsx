import "@fontsource-variable/nunito";
import "@fontsource-variable/nunito/wght-italic.css";
import "@fontsource-variable/fredoka";
import "@fontsource-variable/recursive/full.css";
import "@fontsource/kalam/400.css";
import "./fonts/excalifont.css";
import "katex/dist/katex.min.css";
import "../lib/theme.css";
import "./board.css";
import { createRoot } from "react-dom/client";
import { Sheet } from "./Sheet";

document.documentElement.setAttribute("data-theme", "light");
createRoot(document.getElementById("root")!).render(<Sheet />);
