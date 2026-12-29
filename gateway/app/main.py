import os
from fastapi import FastAPI
from fastapi.responses import ORJSONResponse


INSTANCE_ID = os.getenv("INSTANCE_ID",'local')

app =FastAPI(
    title="SentinelEdge",
    default_response_class=ORJSONResponse,
)


@app.get("/health")
async def health():
    return {"status":"ok","instance":INSTANCE_ID}

