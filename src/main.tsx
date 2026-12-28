import React from "react";
import ReactDOM from "react-dom/client";
import "@fontsource-variable/jetbrains-mono/wght.css";
import App from "./App";
import { host } from "./host";
import { savedTheme, setTheme } from "./theme";

setTheme(savedTheme());

if (host.platform.web && import.meta.env.PROD) navigator.serviceWorker?.register("./sw.js").catch(() => {}); // offline is a bonus

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
