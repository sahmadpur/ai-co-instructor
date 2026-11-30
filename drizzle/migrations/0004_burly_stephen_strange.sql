CREATE TABLE `google_tokens` (
	`email` text PRIMARY KEY NOT NULL,
	`refresh_token_enc` text NOT NULL,
	`scope` text NOT NULL,
	`updated_at` integer NOT NULL
);
