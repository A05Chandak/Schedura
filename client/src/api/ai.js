import axios from "axios";

const ai = axios.create({
  baseURL: import.meta.env.VITE_AI_API_URL || "http://localhost:8000/api",
  timeout: 30000
});

export default ai;
