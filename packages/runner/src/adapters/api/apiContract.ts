/**
 * The types of Consola Cloud's runner routes, generated from apps/cloud-api/openapi.json,
 * filtered to the runner's routes, by `pnpm --filter @consola/runner api:generate`. Never edit
 * this file by hand.
 */

export interface paths {
    "/api/runner/work": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * A runner's long poll for work
         * @description Notes that the runner asked (what it runs, its free slots, whether it takes over sessions), so the pool reads online, then answers its next work: a stop it was not told yet, a takeover if it takes them, or the oldest start it can run within its workspace's cap. With none, the call is held and looked at again on every change this copy of the app makes, and at least every second, for up to 25 seconds, then answered 204. A runner that went away stops it. A look that fails is 503, whenever it fails.
         */
        get: {
            parameters: {
                query: {
                    /** @description The runner, as it names itself in every call: a letter or digit, then up to 63 of letters, digits, `.`, `_` and `-`. */
                    runnerId: string;
                    /** @description How many more sessions the runner can run now, a whole number from 0 to 1000. */
                    slots: string;
                    /** @description The harnesses it runs, comma-separated, each once. */
                    harnesses: string;
                    /** @description `1` when it takes over sessions; left out when not. */
                    takeovers?: string;
                };
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Work for the runner. */
                200: {
                    headers: {
                        /** @description Never kept by a cache. */
                        "Cache-Control"?: "no-store";
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["RunnerWork"];
                    };
                };
                /** @description No work within 25 seconds: the runner asks again. Answered at once, with `Connection: close`, while this copy of the app shuts down. */
                204: {
                    headers: {
                        /** @description Never kept by a cache. */
                        "Cache-Control"?: "no-store";
                        /** @description Sent only while this copy of the app shuts down: the connection ends with the answer, and the runner asks again on a new one. */
                        Connection?: "close";
                        [name: string]: unknown;
                    };
                    content?: never;
                };
                /** @description A query or a body the protocol's reader refuses: a field it does not name or of another shape, or a message about another session than the path names. Why is logged, never what was sent. */
                400: {
                    headers: {
                        /** @description Never kept by a cache. */
                        "Cache-Control"?: "no-store";
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "invalid_request";
                        };
                    };
                };
                /** @description No `Authorization: Bearer <a pool token>`, another token, or no shared pool on this deployment (no runner configured). Answered before anything else is read. */
                401: {
                    headers: {
                        /** @description Never kept by a cache. */
                        "Cache-Control"?: "no-store";
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "runner_refused";
                        };
                    };
                };
                /** @description The database does not answer. The runner calls again. */
                503: {
                    headers: {
                        /** @description Never kept by a cache. */
                        "Cache-Control"?: "no-store";
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "unavailable";
                        };
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/runner/sessions/{sessionId}/claim": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * A runner claims the session it was offered
         * @description At the number it was offered. The answer holds the session's start, the workspace's model key and, for a session with a repository, a git token for it. The same runner's claim made again (its answer lost on the wire) is answered the same lease, with the same token while it has a quarter of an hour left (the app keeps it on the lease, sealed): no token is minted for an answer that was lost. A start whose credentials are missing or refused ends at its claim (`session_ended`): no model key ends it `no_model_key`, a repository the workspace's installations no longer cover `repository_not_offered`; GitHub not answering is `unavailable` until half a lease term (45 seconds by default) passed since the claim, then it ends `github_unavailable`.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    /** @description The session the call is about; a message the call carries may speak of no other. */
                    sessionId: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["RunnerLeaseCall"];
                };
            };
            responses: {
                /** @description The runner holds the lease, and runs the session. */
                200: {
                    headers: {
                        /** @description Never kept by a cache. */
                        "Cache-Control"?: "no-store";
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["RunnerSessionClaim"];
                    };
                };
                /** @description A query or a body the protocol's reader refuses: a field it does not name or of another shape, or a message about another session than the path names. Why is logged, never what was sent. */
                400: {
                    headers: {
                        /** @description Never kept by a cache. */
                        "Cache-Control"?: "no-store";
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "invalid_request";
                        };
                    };
                };
                /** @description No `Authorization: Bearer <a pool token>`, another token, or no shared pool on this deployment (no runner configured). Answered before anything else is read. */
                401: {
                    headers: {
                        /** @description Never kept by a cache. */
                        "Cache-Control"?: "no-store";
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "runner_refused";
                        };
                    };
                };
                /** @description Another runner claimed it first, the number moved on, or its workspace has no free slot: the runner asks for work again. */
                409: {
                    headers: {
                        /** @description Never kept by a cache. */
                        "Cache-Control"?: "no-store";
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "lease_taken";
                        };
                    };
                };
                /** @description The session ended, at its claim or before (a person stopped it), or the app holds none: the runner drops it. */
                410: {
                    headers: {
                        /** @description Never kept by a cache. */
                        "Cache-Control"?: "no-store";
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "session_ended";
                        };
                    };
                };
                /** @description A body over what the app reads. */
                413: {
                    headers: {
                        /** @description Never kept by a cache. */
                        "Cache-Control"?: "no-store";
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "too_large";
                        };
                    };
                };
                /** @description The body is not JSON (`Content-Type: application/json`). */
                415: {
                    headers: {
                        /** @description Never kept by a cache. */
                        "Cache-Control"?: "no-store";
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "unsupported_media_type";
                        };
                    };
                };
                /** @description The database or GitHub does not answer: the runner claims again, at the same number. */
                503: {
                    headers: {
                        /** @description Never kept by a cache. */
                        "Cache-Control"?: "no-store";
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "unavailable";
                        };
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/runner/sessions/{sessionId}/renew": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * A runner renews the lease it holds
         * @description For a lease term (90 seconds by default) from now. `stop` says to stop the session. A fresh git token comes once the last one runs low; a token GitHub refuses because the repository is no longer the workspace's ends the session `repository_not_offered`, with `stop`.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    /** @description The session the call is about; a message the call carries may speak of no other. */
                    sessionId: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["RunnerLeaseCall"];
                };
            };
            responses: {
                /** @description The lease is renewed. */
                200: {
                    headers: {
                        /** @description Never kept by a cache. */
                        "Cache-Control"?: "no-store";
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["RunnerRenewal"];
                    };
                };
                /** @description A query or a body the protocol's reader refuses: a field it does not name or of another shape, or a message about another session than the path names. Why is logged, never what was sent. */
                400: {
                    headers: {
                        /** @description Never kept by a cache. */
                        "Cache-Control"?: "no-store";
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "invalid_request";
                        };
                    };
                };
                /** @description No `Authorization: Bearer <a pool token>`, another token, or no shared pool on this deployment (no runner configured). Answered before anything else is read. */
                401: {
                    headers: {
                        /** @description Never kept by a cache. */
                        "Cache-Control"?: "no-store";
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "runner_refused";
                        };
                    };
                };
                /** @description The runner does not hold the lease at that number: another runner took the session over, or the lease was let go. Nothing changed: the runner drops the session. */
                409: {
                    headers: {
                        /** @description Never kept by a cache. */
                        "Cache-Control"?: "no-store";
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "lease_lost";
                        };
                    };
                };
                /** @description A body over what the app reads. */
                413: {
                    headers: {
                        /** @description Never kept by a cache. */
                        "Cache-Control"?: "no-store";
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "too_large";
                        };
                    };
                };
                /** @description The body is not JSON (`Content-Type: application/json`). */
                415: {
                    headers: {
                        /** @description Never kept by a cache. */
                        "Cache-Control"?: "no-store";
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "unsupported_media_type";
                        };
                    };
                };
                /** @description The database does not answer. The runner calls again. */
                503: {
                    headers: {
                        /** @description Never kept by a cache. */
                        "Cache-Control"?: "no-store";
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "unavailable";
                        };
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/runner/sessions/{sessionId}/update": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * A runner reports a session it holds
         * @description The runner's `session.update`, applied for the session the path names alone, with the sandbox it runs in kept on its lease when the call names one.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    /** @description The session the call is about; a message the call carries may speak of no other. */
                    sessionId: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["RunnerUpdateCall"];
                };
            };
            responses: {
                /** @description Applied. */
                204: {
                    headers: {
                        /** @description Never kept by a cache. */
                        "Cache-Control"?: "no-store";
                        [name: string]: unknown;
                    };
                    content?: never;
                };
                /** @description A query or a body the protocol's reader refuses: a field it does not name or of another shape, or a message about another session than the path names. Why is logged, never what was sent. */
                400: {
                    headers: {
                        /** @description Never kept by a cache. */
                        "Cache-Control"?: "no-store";
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "invalid_request";
                        };
                    };
                };
                /** @description No `Authorization: Bearer <a pool token>`, another token, or no shared pool on this deployment (no runner configured). Answered before anything else is read. */
                401: {
                    headers: {
                        /** @description Never kept by a cache. */
                        "Cache-Control"?: "no-store";
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "runner_refused";
                        };
                    };
                };
                /** @description The runner does not hold the lease at that number: another runner took the session over, or the lease was let go. Nothing changed: the runner drops the session. */
                409: {
                    headers: {
                        /** @description Never kept by a cache. */
                        "Cache-Control"?: "no-store";
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "lease_lost";
                        };
                    };
                };
                /** @description A body over what the app reads. */
                413: {
                    headers: {
                        /** @description Never kept by a cache. */
                        "Cache-Control"?: "no-store";
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "too_large";
                        };
                    };
                };
                /** @description The body is not JSON (`Content-Type: application/json`). */
                415: {
                    headers: {
                        /** @description Never kept by a cache. */
                        "Cache-Control"?: "no-store";
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "unsupported_media_type";
                        };
                    };
                };
                /** @description The database does not answer. The runner calls again. */
                503: {
                    headers: {
                        /** @description Never kept by a cache. */
                        "Cache-Control"?: "no-store";
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "unavailable";
                        };
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/runner/sessions/{sessionId}/record/batches": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * A runner copies out a numbered batch of a session's record
         * @description Kept under the lease, which is checked again in the write: a runner the session was taken from never lands one.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    /** @description The session the call is about; a message the call carries may speak of no other. */
                    sessionId: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["RunnerBatchCall"];
                };
            };
            responses: {
                /** @description The app's answer. */
                200: {
                    headers: {
                        /** @description Never kept by a cache. */
                        "Cache-Control"?: "no-store";
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["RunnerRecordAnswer"];
                    };
                };
                /** @description A query or a body the protocol's reader refuses: a field it does not name or of another shape, or a message about another session than the path names. Why is logged, never what was sent. */
                400: {
                    headers: {
                        /** @description Never kept by a cache. */
                        "Cache-Control"?: "no-store";
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "invalid_request";
                        };
                    };
                };
                /** @description No `Authorization: Bearer <a pool token>`, another token, or no shared pool on this deployment (no runner configured). Answered before anything else is read. */
                401: {
                    headers: {
                        /** @description Never kept by a cache. */
                        "Cache-Control"?: "no-store";
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "runner_refused";
                        };
                    };
                };
                /** @description The runner does not hold the lease at that number: another runner took the session over, or the lease was let go. Nothing changed: the runner drops the session. */
                409: {
                    headers: {
                        /** @description Never kept by a cache. */
                        "Cache-Control"?: "no-store";
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "lease_lost";
                        };
                    };
                };
                /** @description A body over what the app reads. */
                413: {
                    headers: {
                        /** @description Never kept by a cache. */
                        "Cache-Control"?: "no-store";
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "too_large";
                        };
                    };
                };
                /** @description The body is not JSON (`Content-Type: application/json`). */
                415: {
                    headers: {
                        /** @description Never kept by a cache. */
                        "Cache-Control"?: "no-store";
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "unsupported_media_type";
                        };
                    };
                };
                /** @description The database does not answer, or the copy moved meanwhile: nothing was kept, and the runner sends it again. */
                503: {
                    headers: {
                        /** @description Never kept by a cache. */
                        "Cache-Control"?: "no-store";
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "unavailable";
                        };
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/runner/sessions/{sessionId}/record/seal": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * A runner seals a session's record
         * @description Kept as a batch is, under the lease.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    /** @description The session the call is about; a message the call carries may speak of no other. */
                    sessionId: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["RunnerSealCall"];
                };
            };
            responses: {
                /** @description The app's answer. */
                200: {
                    headers: {
                        /** @description Never kept by a cache. */
                        "Cache-Control"?: "no-store";
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["RunnerRecordAnswer"];
                    };
                };
                /** @description A query or a body the protocol's reader refuses: a field it does not name or of another shape, or a message about another session than the path names. Why is logged, never what was sent. */
                400: {
                    headers: {
                        /** @description Never kept by a cache. */
                        "Cache-Control"?: "no-store";
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "invalid_request";
                        };
                    };
                };
                /** @description No `Authorization: Bearer <a pool token>`, another token, or no shared pool on this deployment (no runner configured). Answered before anything else is read. */
                401: {
                    headers: {
                        /** @description Never kept by a cache. */
                        "Cache-Control"?: "no-store";
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "runner_refused";
                        };
                    };
                };
                /** @description The runner does not hold the lease at that number: another runner took the session over, or the lease was let go. Nothing changed: the runner drops the session. */
                409: {
                    headers: {
                        /** @description Never kept by a cache. */
                        "Cache-Control"?: "no-store";
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "lease_lost";
                        };
                    };
                };
                /** @description A body over what the app reads. */
                413: {
                    headers: {
                        /** @description Never kept by a cache. */
                        "Cache-Control"?: "no-store";
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "too_large";
                        };
                    };
                };
                /** @description The body is not JSON (`Content-Type: application/json`). */
                415: {
                    headers: {
                        /** @description Never kept by a cache. */
                        "Cache-Control"?: "no-store";
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "unsupported_media_type";
                        };
                    };
                };
                /** @description The database does not answer, or the copy moved meanwhile: nothing was kept, and the runner sends it again. */
                503: {
                    headers: {
                        /** @description Never kept by a cache. */
                        "Cache-Control"?: "no-store";
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "unavailable";
                        };
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/runner/sessions/{sessionId}/release": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * A runner lets go of the lease it holds
         * @description Once it is done with the session. A session still live then ends `runner_lost`, since its runner gave it up without saying how it ended, and a record the app holds unsealed is sealed `unfinished`.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    /** @description The session the call is about; a message the call carries may speak of no other. */
                    sessionId: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["RunnerLeaseCall"];
                };
            };
            responses: {
                /** @description Let go. */
                204: {
                    headers: {
                        /** @description Never kept by a cache. */
                        "Cache-Control"?: "no-store";
                        [name: string]: unknown;
                    };
                    content?: never;
                };
                /** @description A query or a body the protocol's reader refuses: a field it does not name or of another shape, or a message about another session than the path names. Why is logged, never what was sent. */
                400: {
                    headers: {
                        /** @description Never kept by a cache. */
                        "Cache-Control"?: "no-store";
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "invalid_request";
                        };
                    };
                };
                /** @description No `Authorization: Bearer <a pool token>`, another token, or no shared pool on this deployment (no runner configured). Answered before anything else is read. */
                401: {
                    headers: {
                        /** @description Never kept by a cache. */
                        "Cache-Control"?: "no-store";
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "runner_refused";
                        };
                    };
                };
                /** @description The runner does not hold the lease at that number: another runner took the session over, or the lease was let go. Nothing changed: the runner drops the session. */
                409: {
                    headers: {
                        /** @description Never kept by a cache. */
                        "Cache-Control"?: "no-store";
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "lease_lost";
                        };
                    };
                };
                /** @description A body over what the app reads. */
                413: {
                    headers: {
                        /** @description Never kept by a cache. */
                        "Cache-Control"?: "no-store";
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "too_large";
                        };
                    };
                };
                /** @description The body is not JSON (`Content-Type: application/json`). */
                415: {
                    headers: {
                        /** @description Never kept by a cache. */
                        "Cache-Control"?: "no-store";
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "unsupported_media_type";
                        };
                    };
                };
                /** @description The database does not answer. The runner calls again. */
                503: {
                    headers: {
                        /** @description Never kept by a cache. */
                        "Cache-Control"?: "no-store";
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "unavailable";
                        };
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/runner/sessions/{sessionId}/give-up": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * A runner gives up a claim it could not read
         * @description For a claim the app answered whose answer the runner's reader refused (`claim_unreadable`): the same claim would be answered the same, so the session cannot run. When that runner holds the lease the claim was answered with, the session ends `claim_unreadable` (a fault in Consola, worded as one, never as a runner that went away), the lease is let go, and a record the app holds unsealed is sealed `unfinished`. The field it names is logged; nothing else of the answer reaches the app. A takeover's claim is never given up (its session ran before it): 400 `invalid_request`, and its lease runs out instead.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    /** @description The session the call is about; a message the call carries may speak of no other. */
                    sessionId: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["RunnerGiveUpCall"];
                };
            };
            responses: {
                /** @description Given up, and the session ended. */
                204: {
                    headers: {
                        /** @description Never kept by a cache. */
                        "Cache-Control"?: "no-store";
                        [name: string]: unknown;
                    };
                    content?: never;
                };
                /** @description A query or a body the protocol's reader refuses: a field it does not name or of another shape, or a message about another session than the path names. Why is logged, never what was sent. */
                400: {
                    headers: {
                        /** @description Never kept by a cache. */
                        "Cache-Control"?: "no-store";
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "invalid_request";
                        };
                    };
                };
                /** @description No `Authorization: Bearer <a pool token>`, another token, or no shared pool on this deployment (no runner configured). Answered before anything else is read. */
                401: {
                    headers: {
                        /** @description Never kept by a cache. */
                        "Cache-Control"?: "no-store";
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "runner_refused";
                        };
                    };
                };
                /** @description The runner does not hold the lease at that number: another runner took the session over, or the lease was let go. Nothing changed: the runner drops the session. */
                409: {
                    headers: {
                        /** @description Never kept by a cache. */
                        "Cache-Control"?: "no-store";
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "lease_lost";
                        };
                    };
                };
                /** @description A body over what the app reads. */
                413: {
                    headers: {
                        /** @description Never kept by a cache. */
                        "Cache-Control"?: "no-store";
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "too_large";
                        };
                    };
                };
                /** @description The body is not JSON (`Content-Type: application/json`). */
                415: {
                    headers: {
                        /** @description Never kept by a cache. */
                        "Cache-Control"?: "no-store";
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "unsupported_media_type";
                        };
                    };
                };
                /** @description The database does not answer. The runner calls again. */
                503: {
                    headers: {
                        /** @description Never kept by a cache. */
                        "Cache-Control"?: "no-store";
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "unavailable";
                        };
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
}
export type webhooks = Record<string, never>;
export interface components {
    schemas: {
        /** @description A numbered batch of a session's record. */
        RunnerBatchCall: {
            /** @description The runner, as it names itself in every call: a letter or digit, then up to 63 of letters, digits, `.`, `_` and `-`. */
            runnerId: string;
            /** @description The lease's number: it moves on with every claim and every offer for takeover, so a call at a number the lease left changes nothing. */
            lease: number;
            /** @description A `record.batch`, as the protocol's reader reads one: its `part` is read as the record's reader reads it. */
            batch: {
                [key: string]: unknown;
            };
        } & {
            [key: string]: unknown;
        };
        /** @description A short-lived GitHub token for the session's one repository, with when it runs out. */
        RunnerGitToken: {
            /** @description A secret: kept in the sandbox alone, never logged. Opaque visible ASCII, the protocol's `isGitToken`: GitHub's stateless installation tokens are about 520 characters. */
            token: string;
            /** @description In whole seconds since the epoch. */
            expiresAt: number;
        };
        /** @description A runner gives up a session's claim it could not read. */
        RunnerGiveUpCall: {
            /** @description The runner, as it names itself in every call: a letter or digit, then up to 63 of letters, digits, `.`, `_` and `-`. */
            runnerId: string;
            /** @description The number the runner claimed at (the one it was offered), as its claim named it: it could not read the lease the claim was answered with. */
            lease: number;
            /**
             * @description `claim_unreadable`: the app answered the claim, and the runner's reader refused the answer, as it would every time.
             * @enum {string}
             */
            reason: "claim_unreadable";
            /** @description The field the runner's reader refused (`gitToken.token`), when its reason named one: a field's path, never its value. */
            field?: string;
        } & {
            [key: string]: unknown;
        };
        /** @description What every call about a session carries: the runner, and the lease's number it holds (for a claim, the number it was offered). */
        RunnerLeaseCall: {
            /** @description The runner, as it names itself in every call: a letter or digit, then up to 63 of letters, digits, `.`, `_` and `-`. */
            runnerId: string;
            /** @description The lease's number: it moves on with every claim and every offer for takeover, so a call at a number the lease left changes nothing. */
            lease: number;
        } & {
            [key: string]: unknown;
        };
        /** @description What the app answers a batch or a seal, the protocol's `RecordAnswer`: `record.ack` (held up to `sequence`), `record.resend` (send again from `sequence`) or `record.refused` (the app keeps no more of the record). */
        RunnerRecordAnswer: {
            /** @enum {string} */
            type: "record.ack";
            /** @description The session. */
            sessionId: string;
            sequence: number;
        } | {
            /** @enum {string} */
            type: "record.resend";
            /** @description The session. */
            sessionId: string;
            sequence: number;
        } | {
            /** @enum {string} */
            type: "record.refused";
            /** @description The session. */
            sessionId: string;
            sequence: number;
            reason: string;
        };
        /** @description A lease's renewal, the protocol's `Renewal`. */
        RunnerRenewal: {
            /** @description When the lease now runs out. */
            leaseExpiresAt: number;
            /** @description Whether to stop the session: a person stopped it, or it ended. */
            stop: boolean;
            gitToken?: components["schemas"]["RunnerGitToken"] & unknown;
        };
        /** @description A session's record's seal. */
        RunnerSealCall: {
            /** @description The runner, as it names itself in every call: a letter or digit, then up to 63 of letters, digits, `.`, `_` and `-`. */
            runnerId: string;
            /** @description The lease's number: it moves on with every claim and every offer for takeover, so a call at a number the lease left changes nothing. */
            lease: number;
            /** @description A `record.seal`, as the protocol's reader reads one: its `end` says how the record ends. */
            seal: {
                [key: string]: unknown;
            };
        } & {
            [key: string]: unknown;
        };
        /** @description All a runner needs to run a session it claimed, the protocol's `SessionClaim`. */
        RunnerSessionClaim: {
            /** @description The lease's number: it moves on with every claim and every offer for takeover, so a call at a number the lease left changes nothing. */
            lease: number;
            /** @description When the lease runs out unless it is renewed. */
            leaseExpiresAt: number;
            /** @description The session's start, the protocol's `session.start`. */
            start: {
                /** @enum {string} */
                type: "session.start";
                /** @description The session. */
                sessionId: string;
                workspaceId: string;
                /** @description As `owner/name`; left out for a session with none, which gets no git token. */
                repository?: string;
                /**
                 * @description The agent CLI the session runs.
                 * @enum {string}
                 */
                harness: "claude" | "codex";
                /** @description The public key the session's host checks passes with: never a secret. */
                passPublicKeyPem: string;
                /** @description For an agent run, the protocol's `AgentRun` it was queued with: its first agent, prompt, agents, files and checkout. */
                agentRun?: {
                    [key: string]: unknown;
                };
            };
            /** @description The workspace's model key for the session's harness. A secret: handed to the harness's CLI in the sandbox alone, never logged. */
            modelKey: string;
            /** @description Exactly when `start` names a repository. */
            gitToken: components["schemas"]["RunnerGitToken"] | null;
            /** @description For a takeover, the session the runner takes over in its sandbox; else null. */
            takeover: {
                sandboxId: string;
                /** @description When the session started. */
                startedAt: number;
                /** @description Where the app's copy of the record stands, the protocol's `RecordCopyPoint`; null when it is sealed already. */
                copy: {
                    /** @description The numbered messages the app holds. */
                    held: number;
                    bytes: number;
                    events: number;
                    appDocuments: number;
                } | null;
            } | null;
        };
        /** @description The runner's report of a session it holds. */
        RunnerUpdateCall: {
            /** @description The runner, as it names itself in every call: a letter or digit, then up to 63 of letters, digits, `.`, `_` and `-`. */
            runnerId: string;
            /** @description The lease's number: it moves on with every claim and every offer for takeover, so a call at a number the lease left changes nothing. */
            lease: number;
            /** @description The sandbox the session runs in, once the runner has made it. */
            sandboxId?: string;
            /** @description A `session.update`, as the protocol's reader reads one. */
            update: {
                [key: string]: unknown;
            };
        } & {
            [key: string]: unknown;
        };
        /** @description The runner's next work, the protocol's `RunnerWork`: a start to claim (a session's start, or a takeover), offered to this runner alone for 10 seconds, or a stop for a session it holds. */
        RunnerWork: {
            /** @enum {string} */
            kind: "start";
            /** @description The session. */
            sessionId: string;
            /** @description The lease's number: it moves on with every claim and every offer for takeover, so a call at a number the lease left changes nothing. */
            lease: number;
            /** @description Whether it takes over a session whose runner went away, in the sandbox it runs in. */
            takeover: boolean;
        } | {
            /** @enum {string} */
            kind: "stop";
            /** @description The session. */
            sessionId: string;
            /** @description The lease's number: it moves on with every claim and every offer for takeover, so a call at a number the lease left changes nothing. */
            lease: number;
        };
    };
    responses: never;
    parameters: never;
    requestBodies: never;
    headers: never;
    pathItems: never;
}
export type $defs = Record<string, never>;
export type operations = Record<string, never>;
