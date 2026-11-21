import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import "./island.css";
import { createRoot } from "react-dom/client";
import { Island } from "./Island";

createRoot((document.getElementById("island-root") ?? document.getElementById("root"))!).render(<Island />);
