// Prisma CLI configuration (Prisma 7+).
//
// Netlify Database injects its Postgres connection string as NETLIFY_DB_URL in
// every deploy context, so no DATABASE_URL has to be set by hand. The
// placeholder only lets offline commands (`prisma validate`, `prisma format`,
// `prisma migrate diff --from-empty`) run without a database; they never
// connect to it.
//
// A plain object is exported (instead of `defineConfig` from "prisma/config")
// so this file works with the version-pinned `npx prisma` scripts without
// adding Prisma to the project's dependencies.
export default {
	schema: "prisma/schema.prisma",
	datasource: {
		url: process.env.NETLIFY_DB_URL ?? "postgresql://placeholder@localhost:5432/placeholder",
	},
};
