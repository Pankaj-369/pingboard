CREATE TABLE "daily_monitor_stats" (
	"monitor_id" uuid NOT NULL,
	"day" date NOT NULL,
	"checks" integer NOT NULL,
	"ok_checks" integer NOT NULL,
	"uptime_pct" numeric(5, 2) NOT NULL,
	"avg_response_ms" integer,
	"p95_response_ms" integer,
	CONSTRAINT "daily_monitor_stats_monitor_id_day_pk" PRIMARY KEY("monitor_id","day"),
	CONSTRAINT "daily_monitor_stats_counts" CHECK ("daily_monitor_stats"."ok_checks" BETWEEN 0 AND "daily_monitor_stats"."checks")
);
--> statement-breakpoint
ALTER TABLE "daily_monitor_stats" ADD CONSTRAINT "daily_monitor_stats_monitor_id_monitors_id_fk" FOREIGN KEY ("monitor_id") REFERENCES "public"."monitors"("id") ON DELETE cascade ON UPDATE no action;