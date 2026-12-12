import http from "k6/http";
import { check, sleep } from "k6";
export const options = {
  vus: 4,
  duration: "15s",
  thresholds: { http_req_failed: ["rate<0.01"] },
};
export default function () {
  const res = http.get("http://127.0.0.1:8080/api/v1/metrics", {
    redirects: 0,
  });
  check(res, {
    "snapshot returned": (r) =>
      r.status === 200 && Array.isArray(r.json("Nodes")),
  });
  sleep(0.2);
}
