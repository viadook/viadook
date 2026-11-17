-- This schema belongs exclusively to the processing database/role.
CREATE TABLE IF NOT EXISTS processing_jobs (
    job_id uuid PRIMARY KEY,
    queue_order bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
    request jsonb NOT NULL,
    snapshot jsonb NOT NULL,
    status text NOT NULL CHECK (status IN ('queued', 'running', 'done', 'failed')),
    attempts integer NOT NULL DEFAULT 0,
    attempt_id uuid,
    lease_until timestamptz,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS processing_jobs_queue ON processing_jobs(queue_order) WHERE status = 'queued';
CREATE INDEX IF NOT EXISTS processing_jobs_leases ON processing_jobs(lease_until) WHERE status = 'running';
CREATE TABLE IF NOT EXISTS processing_events (
    id bigserial PRIMARY KEY,
    job_id uuid NOT NULL REFERENCES processing_jobs(job_id),
    snapshot jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS processing_events_job ON processing_events(job_id, id);
