import type { DatabaseSync } from 'node:sqlite';

// Route preferences have a single writer. These views expose the active and
// staged relationships without keeping another editable version of the plan.
export function createRoutingViews(db: DatabaseSync): void {
  db.exec(`
    CREATE VIEW route_plans AS
      WITH candidates AS (
        SELECT 'active' AS state,value AS plan FROM settings WHERE key='INBOUND_SCHEDULE'
        UNION ALL SELECT 'draft',json_extract(value,'$.changes.INBOUND_SCHEDULE')
        FROM documents WHERE key='deployment' AND json_valid(value)
      )
      SELECT state,plan FROM candidates WHERE json_valid(plan);
    CREATE VIEW schedules AS
      SELECT p.state,json_extract(s.value,'$.id') AS id,json_extract(s.value,'$.name') AS name
      FROM route_plans p,json_each(p.plan,'$.schedules') s
      UNION ALL
      SELECT p.state,'schedule-' || (s.key + 1),json_extract(s.value,'$.name')
      FROM route_plans p,json_each(p.plan) s WHERE json_type(p.plan)='array';
    CREATE VIEW schedule_periods AS
      WITH parts AS (
        SELECT p.state,json_extract(s.value,'$.id') AS schedule_id,b.key AS position,b.value AS period
        FROM route_plans p,json_each(p.plan,'$.schedules') s,json_each(s.value,'$.periods') b
        UNION ALL
        SELECT p.state,'schedule-' || (s.key + 1),0,s.value
        FROM route_plans p,json_each(p.plan) s WHERE json_type(p.plan)='array'
      ), hours AS (
        SELECT state,schedule_id,position, json_extract(period,'$.days') AS weekdays,
          json_extract(period,'$.date') AS starts_on,json_extract(period,'$.through') AS ends_on,
          coalesce(json_extract(period,'$.start'),'00:00') AS starts_at,
          coalesce(json_extract(period,'$.end'),'24:00') AS ends_at
        FROM parts
      )
      SELECT state,schedule_id,position,weekdays,starts_on,ends_on,
        CAST(substr(starts_at,1,2) AS INTEGER)*60 + CAST(substr(starts_at,4,2) AS INTEGER) AS start_min,
        CAST(substr(ends_at,1,2) AS INTEGER)*60 + CAST(substr(ends_at,4,2) AS INTEGER) AS end_min
      FROM hours;
    CREATE VIEW schedule_weekdays AS
      SELECT p.state,p.schedule_id,p.position,CAST(day.value AS INTEGER) AS weekday
      FROM schedule_periods p,json_each(p.weekdays) day;
  `);
  updateIncomingRulesView(db);
}

export function updateIncomingRulesView(db: DatabaseSync): void {
  db.exec(`
    DROP VIEW IF EXISTS incoming_rules;
    CREATE VIEW incoming_rules AS
      WITH actions AS (
        SELECT p.state,nullif(json_extract(r.value,'$.scheduleId'),'') AS schedule_id,r.value AS rule
        FROM route_plans p,json_each(p.plan,'$.rules') r
        UNION ALL
        SELECT p.state,'schedule-' || (r.key + 1),r.value
        FROM route_plans p,json_each(p.plan) r WHERE json_type(p.plan)='array'
      )
      SELECT state,json_extract(rule,'$.line') || '/' || coalesce(schedule_id,'') ||
        CASE WHEN json_extract(rule,'$.scheduleMatch')='outside' THEN '/outside' ELSE '' END AS id,
        json_extract(rule,'$.line') AS line_id,schedule_id,json_extract(rule,'$.route') AS action,
        json_extract(rule,'$.target') AS target_number,json_extract(rule,'$.profileId') AS assistant_id,
        json_extract(rule,'$.ringSeconds') AS ring_s,json_extract(rule,'$.fallback') AS no_answer,
        coalesce(json_extract(rule,'$.callbackPriority'),0) AS expected_first,
        CASE WHEN schedule_id IS NOT NULL THEN coalesce(json_extract(rule,'$.scheduleMatch'),'inside') END AS schedule_match,
        coalesce(json_extract(rule,'$.priority'),0) AS priority
      FROM actions;
  `);
}
