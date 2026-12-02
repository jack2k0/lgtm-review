import { createRoot } from "react-dom/client";
import { App } from "./App";
import { tokenAtLocation } from "./token";
import "./styles.css";

const { token } = tokenAtLocation();
createRoot(document.getElementById("root")!).render(<App token={token} />);
