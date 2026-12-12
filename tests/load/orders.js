import http from "k6/http";
import { check, sleep } from "k6";
export const options = {
  vus: 8,
  iterations: 500,
  thresholds: { checks: ["rate==1"] },
};
const base = "http://127.0.0.1:8080/api/v1/";
const post = (path, body) =>
  http.post(base + path, JSON.stringify(body), {
    headers: { "Content-Type": "application/json" },
    redirects: 0,
  });
export function setup() {
  const r = post("experiments", {
    Name: "k6 · external orders",
    External: true,
    Users: 8,
    Total: 500,
    Seconds: 60,
  });
  if (r.status !== 201) throw Error(r.body);
  const id = r.json("ID");
  if (post("experiments/" + id + "/start", {}).status !== 202)
    throw Error("Cannot start");
  return id;
}
export default function (id) {
  const res = post("reservations", {
    ID: id,
    Key: "k6-" + __VU + "-" + __ITER,
  });
  check(res, { "reservation processed": (r) => r.status === 200 });
  sleep(0.01);
}
