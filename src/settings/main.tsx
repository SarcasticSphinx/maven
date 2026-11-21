import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import "../lib/theme.css";
import "./settings.css";
import { createRoot } from "react-dom/client";
import { SettingsApp } from "./Settings";

createRoot(document.getElementById("root")!).render(<SettingsApp />);
