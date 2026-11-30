CREATE TABLE `assignment_sheet_tabs` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`course_id` text NOT NULL,
	`assignment_id` text NOT NULL,
	`sheet_id` integer NOT NULL,
	`sheet_title` text NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `course_sheets` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`course_id` text NOT NULL,
	`spreadsheet_id` text NOT NULL,
	`spreadsheet_title` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `sheet_syncs` (
	`id` text PRIMARY KEY NOT NULL,
	`run_id` text NOT NULL,
	`spreadsheet_id` text NOT NULL,
	`sheet_id` integer NOT NULL,
	`sheet_title` text NOT NULL,
	`written` integer NOT NULL,
	`unmatched` text NOT NULL,
	`skipped` text NOT NULL,
	`synced_at` integer NOT NULL,
	FOREIGN KEY (`run_id`) REFERENCES `runs`(`id`) ON UPDATE no action ON DELETE cascade
);
