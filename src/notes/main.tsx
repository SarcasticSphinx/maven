import "@fontsource-variable/nunito";
import "@fontsource-variable/nunito/wght-italic.css";
import "@fontsource-variable/fredoka";
import "@fontsource-variable/recursive/full.css";
import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import "@fontsource-variable/source-serif-4";
import "@fontsource-variable/source-serif-4/wght-italic.css";
import "@fontsource/kalam/400.css";
import "../board/fonts/excalifont.css";
import "katex/dist/katex.min.css";
import "../lib/theme.css";
import "../board/board.css";
import "./notes.css";
import { createRoot } from "react-dom/client";
import { App } from "./App";

document.documentElement.setAttribute("data-theme", "light");
createRoot(document.getElementById("root")!).render(<App />);
