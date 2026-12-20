import React from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.js";
import { I18nProvider } from "./i18n/index.js";
import "./styles.css";
import "./styles/analysis-sheet.css";
import "./styles/memo-and-code.css";
import "./styles/motion-polish.css";
import "./styles/wp4b-visual.css";

const container = document.getElementById("root");
if (container) {
  createRoot(container).render(
    <React.StrictMode>
      <I18nProvider>
        <App />
      </I18nProvider>
    </React.StrictMode>,
  );
}
