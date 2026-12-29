import http from 'k6/http';
import { check } from 'k6';

const TARGET = __ENV.TARGET || 'http://localhost:8000/health';

export const options = {
    scenarios: {
        one_million: {
            executor: 'shared-iterations',
            vus: 200,
            iterations: 1000000,
            maxDuration: '5m',
        },
    },
};

export default function () {
    const res = http.get(TARGET);
    check(res, {
        'status is 200': (r) => r.status === 200,
    });
}