import http from 'k6/http';
import { check } from 'k6';

const TARGET = __ENV.TARGET || 'http://localhost:8001/health';

export const options = {
  stages: [
    { duration: '10s', target: 50 },   // warm up to 50 concurrent users
    { duration: '20s', target: 200 },  // hold 200 concurrent users hammering it
    { duration: '5s', target: 0 },     // cool down
  ],
};

export default function () {
  const res = http.get(TARGET);
  check(res, {
    'status is 200': (r) => r.status === 200,
  });
}