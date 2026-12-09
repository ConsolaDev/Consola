/**
 * The types of Consola Cloud's API, generated from apps/cloud-api/openapi.json by
 * `pnpm --filter @consola/session-gateway api:generate`. Never edit this file by hand.
 */

export interface paths {
    "/api/sign-in/methods": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** The ways to sign in here */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The ways this deployment offers, for anyone. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["SignInMethods"];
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
    "/api/me": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Who is signed in */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The person and their active workspace. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Me"];
                    };
                };
                /** @description Nobody is signed in. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "signed_out";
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
    "/api/me/workspace": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        /** Make one of my workspaces active */
        put: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["ActiveWorkspace"];
                };
            };
            responses: {
                /** @description The workspace now active. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["MyWorkspace"];
                    };
                };
                /** @description The body is not what the route takes. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "invalid_request";
                        };
                    };
                };
                /** @description Nobody is signed in. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "signed_out";
                        };
                    };
                };
                /** @description The change did not come from the web app. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "bad_origin";
                        };
                    };
                };
                /** @description No workspace of the person’s has that id, whether or not one exists. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "workspace_not_found";
                        };
                    };
                };
                /** @description The body is not JSON (`Content-Type: application/json`). */
                415: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "unsupported_media_type";
                        };
                    };
                };
            };
        };
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/me/workspace/icon": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        /**
         * Set or clear my active workspace's icon
         * @description Only an owner or an admin of the workspace may. It changes the icon alone, never the workspace’s name, slug or region. Takes `x-consola-workspace`: the workspace the page shows, which must be the session’s active one.
         */
        put: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["WorkspaceIconChange"];
                };
            };
            responses: {
                /** @description The workspace, wearing the icon it was given. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["MyWorkspace"];
                    };
                };
                /** @description The icon is not one of the set, the body is not what the route takes, or there is no `x-consola-workspace` header. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "icon_unknown";
                        } | {
                            /** @enum {string} */
                            error: "invalid_request";
                        };
                    };
                };
                /** @description Nobody is signed in. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "signed_out";
                        };
                    };
                };
                /** @description The person is not in the workspace, is a member who may not change it, or the change did not come from the web app. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_a_member";
                        } | {
                            /** @enum {string} */
                            error: "not_allowed";
                        } | {
                            /** @enum {string} */
                            error: "bad_origin";
                        };
                    };
                };
                /** @description The session has no active workspace, or the page shows another one than the session’s (another tab switched it). */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "no_active_workspace";
                        } | {
                            /** @enum {string} */
                            error: "workspace_switched";
                        };
                    };
                };
                /** @description The body is not JSON (`Content-Type: application/json`). */
                415: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "unsupported_media_type";
                        };
                    };
                };
            };
        };
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/me/preferences": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * My own settings
         * @description They are the person’s, not a workspace’s, so a session with no workspace open has them too. Someone who never chose has the defaults.
         */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The person’s settings. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Preferences"];
                    };
                };
                /** @description Nobody is signed in. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "signed_out";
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
    "/api/me/preferences/theme": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        /**
         * Choose how Consola’s pages look to me
         * @description It changes the theme alone, on the asker’s own account. It names no workspace, so it takes no `x-consola-workspace`.
         */
        put: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["ThemeChange"];
                };
            };
            responses: {
                /** @description The person’s settings, wearing the theme they chose. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Preferences"];
                    };
                };
                /** @description The theme is not one of the three, or the body is not what the route takes. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "theme_unknown";
                        } | {
                            /** @enum {string} */
                            error: "invalid_request";
                        };
                    };
                };
                /** @description Nobody is signed in. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "signed_out";
                        };
                    };
                };
                /** @description The change did not come from the web app. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "bad_origin";
                        };
                    };
                };
                /** @description The body is not JSON (`Content-Type: application/json`). */
                415: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "unsupported_media_type";
                        };
                    };
                };
            };
        };
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/me/workspace/members": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * My active workspace's members, in the order they joined
         * @description Every member of the workspace may list them. A person is named by the id the rest of the API knows them by (`id`), so the web app can put a name to the ids other answers hold.
         */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The members, and what the person may do with each. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["MembersList"];
                    };
                };
                /** @description Nobody is signed in. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "signed_out";
                        };
                    };
                };
                /** @description The person is not in the workspace their session names, any more or ever. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_a_member";
                        };
                    };
                };
                /** @description The session has no active workspace. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "no_active_workspace";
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
    "/api/me/workspace/members/{personId}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post?: never;
        /**
         * Remove a member from my active workspace
         * @description An owner may remove anyone else, an admin anyone else but an owner, and a member no one; nobody removes themselves (they leave instead), and the last owner stays. The member is taken out of every team of the workspace and their Slack links there go, and their cloud sessions there end. Takes `x-consola-workspace`: the workspace the page shows, which must be the session’s active one.
         */
        delete: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    /** @description The member's id. */
                    personId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The members left. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["MembersList"];
                    };
                };
                /** @description There is no `x-consola-workspace` header. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "invalid_request";
                        };
                    };
                };
                /** @description Nobody is signed in. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "signed_out";
                        };
                    };
                };
                /** @description The person is not in the workspace (`not_a_member`), may not remove that member, themselves included (`not_allowed`), or the change did not come from the web app (`bad_origin`). */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_a_member";
                        } | {
                            /** @enum {string} */
                            error: "not_allowed";
                        } | {
                            /** @enum {string} */
                            error: "bad_origin";
                        };
                    };
                };
                /** @description The workspace has no member with that id, whether or not they are in another. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "member_not_found";
                        };
                    };
                };
                /** @description The session has no active workspace, the page shows another one than the session’s (another tab switched it), or the change would leave the workspace with no owner (`last_owner`). */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "no_active_workspace";
                        } | {
                            /** @enum {string} */
                            error: "workspace_switched";
                        } | {
                            /** @enum {string} */
                            error: "last_owner";
                        };
                    };
                };
            };
        };
        options?: never;
        head?: never;
        /**
         * Give a member of my active workspace another role
         * @description An owner may give anyone any role; an admin may give anyone but an owner the admin or member role; a member may change no role. The last owner keeps theirs. Takes `x-consola-workspace`: the workspace the page shows, which must be the session’s active one.
         */
        patch: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    /** @description The member's id. */
                    personId: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["MemberRoleChange"];
                };
            };
            responses: {
                /** @description The members, with the change made. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["MembersList"];
                    };
                };
                /** @description The body is not what the route takes, or there is no `x-consola-workspace` header. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "invalid_request";
                        };
                    };
                };
                /** @description Nobody is signed in. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "signed_out";
                        };
                    };
                };
                /** @description The person is not in the workspace (`not_a_member`), may not give the member that role (`not_allowed`), or the change did not come from the web app (`bad_origin`). */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_a_member";
                        } | {
                            /** @enum {string} */
                            error: "not_allowed";
                        } | {
                            /** @enum {string} */
                            error: "bad_origin";
                        };
                    };
                };
                /** @description The workspace has no member with that id, whether or not they are in another. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "member_not_found";
                        };
                    };
                };
                /** @description The session has no active workspace, the page shows another one than the session’s (another tab switched it), or the change would leave the workspace with no owner (`last_owner`). */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "no_active_workspace";
                        } | {
                            /** @enum {string} */
                            error: "workspace_switched";
                        } | {
                            /** @enum {string} */
                            error: "last_owner";
                        };
                    };
                };
                /** @description The body is not JSON (`Content-Type: application/json`). */
                415: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "unsupported_media_type";
                        };
                    };
                };
            };
        };
        trace?: never;
    };
    "/api/me/workspace/leave": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Leave my active workspace
         * @description Anyone may leave but the last owner. The person is taken out of every team of the workspace and their Slack links there go, and their cloud sessions there end. Their session then opens the workspace a new session would, or none. Takes `x-consola-workspace`: the workspace the page shows, which must be the session’s active one.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The person is out of the workspace. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["LeftWorkspace"];
                    };
                };
                /** @description There is no `x-consola-workspace` header. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "invalid_request";
                        };
                    };
                };
                /** @description Nobody is signed in. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "signed_out";
                        };
                    };
                };
                /** @description The person is not in the workspace (`not_a_member`), or the change did not come from the web app (`bad_origin`). */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_a_member";
                        } | {
                            /** @enum {string} */
                            error: "bad_origin";
                        };
                    };
                };
                /** @description The session has no active workspace, the page shows another one than the session’s (another tab switched it), or the person is the workspace’s last owner (`last_owner`). */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "no_active_workspace";
                        } | {
                            /** @enum {string} */
                            error: "workspace_switched";
                        } | {
                            /** @enum {string} */
                            error: "last_owner";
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
    "/api/me/workspace/invitations": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * My active workspace's pending invites, newest first
         * @description Owners and admins may list them; expired ones are listed too. Takes `x-consola-workspace`: the workspace the page shows, which must be the session’s active one.
         */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The pending invites, each with where it stands and what the person may do with it. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["InvitationsList"];
                    };
                };
                /** @description There is no `x-consola-workspace` header. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "invalid_request";
                        };
                    };
                };
                /** @description Nobody is signed in. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "signed_out";
                        };
                    };
                };
                /** @description The person is not in the workspace (`not_a_member`), or may not see them (a member) (`not_allowed`). */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_a_member";
                        } | {
                            /** @enum {string} */
                            error: "not_allowed";
                        };
                    };
                };
                /** @description The session has no active workspace, or the page shows another one than the session’s (another tab switched it). */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "no_active_workspace";
                        } | {
                            /** @enum {string} */
                            error: "workspace_switched";
                        };
                    };
                };
            };
        };
        put?: never;
        /**
         * Invite someone to my active workspace
         * @description An owner may invite as any role, an admin as an admin or a member, and a member not at all. The invite lasts a week, and its email is sent when email is configured. Takes `x-consola-workspace`: the workspace the page shows, which must be the session’s active one.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["InviteRequest"];
                };
            };
            responses: {
                /** @description The invite, with its link and how its email went. */
                201: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["InviteSent"];
                    };
                };
                /** @description The address is not one (`email_invalid`), a team is not one of the workspace’s (`team_unknown`), or the body is not what the route takes or there is no `x-consola-workspace` header (`invalid_request`). */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "invalid_request";
                        } | {
                            /** @enum {string} */
                            error: "email_invalid";
                        } | {
                            /** @enum {string} */
                            error: "team_unknown";
                        };
                    };
                };
                /** @description Nobody is signed in. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "signed_out";
                        };
                    };
                };
                /** @description The person is not in the workspace (`not_a_member`), or may not invite as that role (`not_allowed`), or the change did not come from the web app (`bad_origin`). */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_a_member";
                        } | {
                            /** @enum {string} */
                            error: "not_allowed";
                        } | {
                            /** @enum {string} */
                            error: "bad_origin";
                        };
                    };
                };
                /** @description The session has no active workspace, the page shows another one than the session’s (another tab switched it), someone with that address is a member (`already_member`), or the address has a pending invite (`already_invited`, with it). */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "no_active_workspace";
                        } | {
                            /** @enum {string} */
                            error: "workspace_switched";
                        } | {
                            /** @enum {string} */
                            error: "already_member";
                        } | components["schemas"]["AlreadyInvited"];
                    };
                };
                /** @description The body is not JSON (`Content-Type: application/json`). */
                415: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "unsupported_media_type";
                        };
                    };
                };
                /** @description Another email would pass a limit (each 24 hours: 50 from one person, 50 from one workspace, 3 to one address in a workspace, revoked invites included), or the workspace has 200 pending invites. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "invite_limit";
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
    "/api/me/workspace/invitations/{invitationId}/resend": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Send a pending invite again
         * @description A new link (the earlier one stops working), a new week, and the person as its sender, then its email when email is configured. An expired invite is pending again once resent, so the workspace’s pending limit counts for it. An owner may resend any invite, an admin any but an owner’s. Takes `x-consola-workspace`: the workspace the page shows, which must be the session’s active one.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    /** @description The invite's id. */
                    invitationId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The invite, with its new link and how its email went. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["InviteSent"];
                    };
                };
                /** @description There is no `x-consola-workspace` header. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "invalid_request";
                        };
                    };
                };
                /** @description Nobody is signed in. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "signed_out";
                        };
                    };
                };
                /** @description The person is not in the workspace (`not_a_member`), or may not resend it (`not_allowed`), or the change did not come from the web app (`bad_origin`). */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_a_member";
                        } | {
                            /** @enum {string} */
                            error: "not_allowed";
                        } | {
                            /** @enum {string} */
                            error: "bad_origin";
                        };
                    };
                };
                /** @description The workspace has no pending invite with that id, whether or not another workspace does. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "invitation_not_found";
                        };
                    };
                };
                /** @description The session has no active workspace, or the page shows another one than the session’s (another tab switched it). */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "no_active_workspace";
                        } | {
                            /** @enum {string} */
                            error: "workspace_switched";
                        };
                    };
                };
                /** @description Another email would pass a limit (each 24 hours: 50 from one person, 50 from one workspace, 3 to one address in a workspace, revoked invites included), or the workspace has 200 pending invites. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "invite_limit";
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
    "/api/me/workspace/invitations/{invitationId}/link": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Make a new link for a pending invite
         * @description For the person to hand on themselves: the earlier link stops working and they are its sender, but its expiry stays and no email is sent, so its `emailStatus` is `off` from then on. An expired invite gets none: it is resent instead. An owner may for any invite, an admin for any but an owner’s. Takes `x-consola-workspace`: the workspace the page shows, which must be the session’s active one.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    /** @description The invite's id. */
                    invitationId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The invite, with its new link. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["InviteLinked"];
                    };
                };
                /** @description There is no `x-consola-workspace` header. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "invalid_request";
                        };
                    };
                };
                /** @description Nobody is signed in. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "signed_out";
                        };
                    };
                };
                /** @description The person is not in the workspace (`not_a_member`), or may not make a link for it (`not_allowed`), or the change did not come from the web app (`bad_origin`). */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_a_member";
                        } | {
                            /** @enum {string} */
                            error: "not_allowed";
                        } | {
                            /** @enum {string} */
                            error: "bad_origin";
                        };
                    };
                };
                /** @description The workspace has no pending invite with that id, whether or not another workspace does. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "invitation_not_found";
                        };
                    };
                };
                /** @description The session has no active workspace, the page shows another one than the session’s (another tab switched it), or the invite has expired (`invitation_expired`: resend it instead), and nothing changed. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "no_active_workspace";
                        } | {
                            /** @enum {string} */
                            error: "workspace_switched";
                        } | {
                            /** @enum {string} */
                            error: "invitation_expired";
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
    "/api/me/workspace/invitations/{invitationId}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post?: never;
        /**
         * Revoke a pending invite
         * @description Its link stops working, and the teams it held let go of it. An owner may revoke any invite, an admin any but an owner’s. Takes `x-consola-workspace`: the workspace the page shows, which must be the session’s active one.
         */
        delete: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    /** @description The invite's id. */
                    invitationId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The invite is revoked. */
                204: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content?: never;
                };
                /** @description There is no `x-consola-workspace` header. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "invalid_request";
                        };
                    };
                };
                /** @description Nobody is signed in. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "signed_out";
                        };
                    };
                };
                /** @description The person is not in the workspace (`not_a_member`), or may not revoke it (`not_allowed`), or the change did not come from the web app (`bad_origin`). */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_a_member";
                        } | {
                            /** @enum {string} */
                            error: "not_allowed";
                        } | {
                            /** @enum {string} */
                            error: "bad_origin";
                        };
                    };
                };
                /** @description The workspace has no pending invite with that id, whether or not another workspace does. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "invitation_not_found";
                        };
                    };
                };
                /** @description The session has no active workspace, or the page shows another one than the session’s (another tab switched it). */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "no_active_workspace";
                        } | {
                            /** @enum {string} */
                            error: "workspace_switched";
                        };
                    };
                };
            };
        };
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/invitations/{token}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * What an invite link is
         * @description Needs no session, so the link’s holder sees what it is before signing in: the token is the secret. With a session, `forYou` says whether it is for the person signed in.
         */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    /** @description The token the invite’s link holds. */
                    token: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The invite, wherever it stands. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["InvitationPreview"];
                    };
                };
                /** @description No invite has that token: none ever did, or a new link replaced it. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "invitation_not_found";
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
    "/api/invitations/{token}/accept": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Accept an invite, by its link
         * @description The person joins its workspace with its role, in its first team and the teams it holds, and their session opens it. Accepting again answers the same. The person signed in answers it with their own address, which must be verified and the invited one, whatever its case. It takes no `x-consola-workspace`: the person is not in the invite’s workspace yet.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    /** @description The token the invite’s link holds. */
                    token: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The person is in the workspace. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["InvitationAccepted"];
                    };
                };
                /** @description Nobody is signed in. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "signed_out";
                        };
                    };
                };
                /** @description The invite is for another address, or the person’s is not verified (`invitation_for_another_email`, with the invited one masked), or the change did not come from the web app (`bad_origin`). Nothing changed. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["InvitationForAnotherEmail"] | {
                            /** @enum {string} */
                            error: "bad_origin";
                        };
                    };
                };
                /** @description No invite has that token: none ever did, or a new link replaced it. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "invitation_not_found";
                        };
                    };
                };
                /** @description The invite is no longer pending, and nothing changed. */
                410: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["InvitationClosed"];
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
    "/api/invitations/{token}/decline": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Decline an invite, by its link
         * @description The invite is closed, and the teams it held let go of it. The person signed in answers it with their own address, which must be verified and the invited one, whatever its case. It takes no `x-consola-workspace`: the person is not in the invite’s workspace yet.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    /** @description The token the invite’s link holds. */
                    token: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The invite is declined. */
                204: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content?: never;
                };
                /** @description Nobody is signed in. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "signed_out";
                        };
                    };
                };
                /** @description The invite is for another address, or the person’s is not verified (`invitation_for_another_email`, with the invited one masked), or the change did not come from the web app (`bad_origin`). Nothing changed. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["InvitationForAnotherEmail"] | {
                            /** @enum {string} */
                            error: "bad_origin";
                        };
                    };
                };
                /** @description No invite has that token: none ever did, or a new link replaced it. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "invitation_not_found";
                        };
                    };
                };
                /** @description The invite is no longer pending, and nothing changed. */
                410: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["InvitationClosed"];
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
    "/api/me/invitations": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * The invites I may accept, newest first
         * @description The pending invites to the person’s address, in every workspace; none while it is not verified. An expired invite, and one whose sender may no longer grant its role, are left out.
         */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The invites. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["MyInvitationsList"];
                    };
                };
                /** @description Nobody is signed in. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "signed_out";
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
    "/api/me/invitations/{invitationId}/accept": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Accept one of my invites
         * @description As accepting by the link does. The person signed in answers it with their own address, which must be verified and the invited one, whatever its case. It takes no `x-consola-workspace`: the person is not in the invite’s workspace yet.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    /** @description The invite's id. */
                    invitationId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The person is in the workspace. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["InvitationAccepted"];
                    };
                };
                /** @description Nobody is signed in. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "signed_out";
                        };
                    };
                };
                /** @description The invite is for another address, or the person’s is not verified (`invitation_for_another_email`, with the invited one masked), or the change did not come from the web app (`bad_origin`). Nothing changed. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["InvitationForAnotherEmail"] | {
                            /** @enum {string} */
                            error: "bad_origin";
                        };
                    };
                };
                /** @description No invite has that id, in any workspace. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "invitation_not_found";
                        };
                    };
                };
                /** @description The invite is no longer pending, and nothing changed. */
                410: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["InvitationClosed"];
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
    "/api/me/invitations/{invitationId}/decline": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Decline one of my invites
         * @description As declining by the link does. The person signed in answers it with their own address, which must be verified and the invited one, whatever its case. It takes no `x-consola-workspace`: the person is not in the invite’s workspace yet.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    /** @description The invite's id. */
                    invitationId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The invite is declined. */
                204: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content?: never;
                };
                /** @description Nobody is signed in. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "signed_out";
                        };
                    };
                };
                /** @description The invite is for another address, or the person’s is not verified (`invitation_for_another_email`, with the invited one masked), or the change did not come from the web app (`bad_origin`). Nothing changed. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["InvitationForAnotherEmail"] | {
                            /** @enum {string} */
                            error: "bad_origin";
                        };
                    };
                };
                /** @description No invite has that id, in any workspace. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "invitation_not_found";
                        };
                    };
                };
                /** @description The invite is no longer pending, and nothing changed. */
                410: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["InvitationClosed"];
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
    "/api/workspaces": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** My workspaces, in the order I joined them */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The person’s workspaces. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            workspaces: components["schemas"]["MyWorkspace"][];
                        };
                    };
                };
                /** @description Nobody is signed in. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "signed_out";
                        };
                    };
                };
            };
        };
        put?: never;
        /** Make a workspace, owned by me and active in my session */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["NewWorkspace"];
                };
            };
            responses: {
                /** @description The workspace made, with the person as its owner. */
                201: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["MyWorkspace"];
                    };
                };
                /** @description The rules refuse the workspace, or the body is not JSON. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["InvalidWorkspace"] | {
                            /** @enum {string} */
                            error: "invalid_request";
                        };
                    };
                };
                /** @description Nobody is signed in. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "signed_out";
                        };
                    };
                };
                /** @description The change did not come from the web app. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "bad_origin";
                        };
                    };
                };
                /** @description A workspace has that slug. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "slug_taken";
                        };
                    };
                };
                /** @description The body is not JSON (`Content-Type: application/json`). */
                415: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "unsupported_media_type";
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
    "/api/teams": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** The caller's workspace's teams, as the caller sees them */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The teams. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["TeamList"];
                    };
                };
                /** @description No `x-consola-workspace` header: the request does not say which workspace its page shows. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "invalid_request";
                        };
                    };
                };
                /** @description No session: the person is signed out. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "signed_out";
                        };
                    };
                };
                /** @description The person is not a member of the workspace their session has active, or no longer. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_a_member";
                        };
                    };
                };
                /** @description The session has no workspace active (`no_active_workspace`), or another than the page shows (`workspace_switched`): another tab switched it. Loading the page again is the fix. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "no_active_workspace";
                        } | {
                            /** @enum {string} */
                            error: "workspace_switched";
                        };
                    };
                };
            };
        };
        put?: never;
        /** Make a team, with nobody in it */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["TeamName"];
                };
            };
            responses: {
                /** @description The team made. */
                201: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Team"];
                    };
                };
                /** @description The rules refuse the name, or the body is not what the route takes. Or (`invalid_request`): No `x-consola-workspace` header: the request does not say which workspace its page shows. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["InvalidTeam"] | {
                            /** @enum {string} */
                            error: "invalid_request";
                        };
                    };
                };
                /** @description No session: the person is signed out. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "signed_out";
                        };
                    };
                };
                /** @description The caller’s role does not manage teams (`not_allowed`). Or: The person is not a member of the workspace their session has active, or no longer (`not_a_member`), or the change did not come from the web app (`bad_origin`). */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_allowed";
                        } | {
                            /** @enum {string} */
                            error: "not_a_member";
                        } | {
                            /** @enum {string} */
                            error: "bad_origin";
                        };
                    };
                };
                /** @description Another team of the workspace has the name, in any case (`name_taken`). Or: The session has no workspace active (`no_active_workspace`), or another than the page shows (`workspace_switched`): another tab switched it. Loading the page again is the fix. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "name_taken";
                        } | {
                            /** @enum {string} */
                            error: "no_active_workspace";
                        } | {
                            /** @enum {string} */
                            error: "workspace_switched";
                        };
                    };
                };
                /** @description The body is not JSON (`Content-Type: application/json`). */
                415: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "unsupported_media_type";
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
    "/api/teams/{teamId}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post?: never;
        /** Delete a team, and every place in it */
        delete: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    teamId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The team is gone. */
                204: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content?: never;
                };
                /** @description No `x-consola-workspace` header: the request does not say which workspace its page shows. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "invalid_request";
                        };
                    };
                };
                /** @description No session: the person is signed out. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "signed_out";
                        };
                    };
                };
                /** @description The caller’s role does not manage teams (`not_allowed`). Or: The person is not a member of the workspace their session has active, or no longer (`not_a_member`), or the change did not come from the web app (`bad_origin`). */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_allowed";
                        } | {
                            /** @enum {string} */
                            error: "not_a_member";
                        } | {
                            /** @enum {string} */
                            error: "bad_origin";
                        };
                    };
                };
                /** @description The workspace has no team with that id, whether or not another workspace does. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "team_not_found";
                        };
                    };
                };
                /** @description The workspace's first team, which is never deleted (`first_team`), or a team that owns a factory, which is not deleted while it does (`owns_factories`). Or: The session has no workspace active (`no_active_workspace`), or another than the page shows (`workspace_switched`): another tab switched it. Loading the page again is the fix. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "first_team";
                        } | {
                            /** @enum {string} */
                            error: "owns_factories";
                        } | {
                            /** @enum {string} */
                            error: "no_active_workspace";
                        } | {
                            /** @enum {string} */
                            error: "workspace_switched";
                        };
                    };
                };
            };
        };
        options?: never;
        head?: never;
        /** Rename a team, the first one included */
        patch: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    teamId: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["TeamName"];
                };
            };
            responses: {
                /** @description The team, renamed. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Team"];
                    };
                };
                /** @description The rules refuse the name, or the body is not what the route takes. Or (`invalid_request`): No `x-consola-workspace` header: the request does not say which workspace its page shows. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["InvalidTeam"] | {
                            /** @enum {string} */
                            error: "invalid_request";
                        };
                    };
                };
                /** @description No session: the person is signed out. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "signed_out";
                        };
                    };
                };
                /** @description The caller’s role does not manage teams (`not_allowed`). Or: The person is not a member of the workspace their session has active, or no longer (`not_a_member`), or the change did not come from the web app (`bad_origin`). */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_allowed";
                        } | {
                            /** @enum {string} */
                            error: "not_a_member";
                        } | {
                            /** @enum {string} */
                            error: "bad_origin";
                        };
                    };
                };
                /** @description The workspace has no team with that id, whether or not another workspace does. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "team_not_found";
                        };
                    };
                };
                /** @description Another team of the workspace has the name, in any case (`name_taken`). Or: The session has no workspace active (`no_active_workspace`), or another than the page shows (`workspace_switched`): another tab switched it. Loading the page again is the fix. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "name_taken";
                        } | {
                            /** @enum {string} */
                            error: "no_active_workspace";
                        } | {
                            /** @enum {string} */
                            error: "workspace_switched";
                        };
                    };
                };
                /** @description The body is not JSON (`Content-Type: application/json`). */
                415: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "unsupported_media_type";
                        };
                    };
                };
            };
        };
        trace?: never;
    };
    "/api/teams/{teamId}/members/{personId}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        /**
         * Make a member of the workspace a member of a team
         * @description Someone already in the team stays as they are.
         */
        put: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    teamId: string;
                    /** @description The person's id. */
                    personId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The team, with the person in it. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Team"];
                    };
                };
                /** @description No `x-consola-workspace` header: the request does not say which workspace its page shows. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "invalid_request";
                        };
                    };
                };
                /** @description No session: the person is signed out. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "signed_out";
                        };
                    };
                };
                /** @description The caller’s role does not manage teams (`not_allowed`). Or: The person is not a member of the workspace their session has active, or no longer (`not_a_member`), or the change did not come from the web app (`bad_origin`). */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_allowed";
                        } | {
                            /** @enum {string} */
                            error: "not_a_member";
                        } | {
                            /** @enum {string} */
                            error: "bad_origin";
                        };
                    };
                };
                /** @description The workspace has no team with that id, whether or not another workspace does. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "team_not_found";
                        };
                    };
                };
                /** @description The person is not a member of the workspace (`not_a_workspace_member`). Or: The session has no workspace active (`no_active_workspace`), or another than the page shows (`workspace_switched`): another tab switched it. Loading the page again is the fix. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_a_workspace_member";
                        } | {
                            /** @enum {string} */
                            error: "no_active_workspace";
                        } | {
                            /** @enum {string} */
                            error: "workspace_switched";
                        };
                    };
                };
            };
        };
        post?: never;
        /**
         * Take a person out of a team
         * @description Someone not in the team changes nothing.
         */
        delete: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    teamId: string;
                    /** @description The person's id. */
                    personId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The team, without the person. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Team"];
                    };
                };
                /** @description No `x-consola-workspace` header: the request does not say which workspace its page shows. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "invalid_request";
                        };
                    };
                };
                /** @description No session: the person is signed out. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "signed_out";
                        };
                    };
                };
                /** @description The caller’s role does not manage teams (`not_allowed`). Or: The person is not a member of the workspace their session has active, or no longer (`not_a_member`), or the change did not come from the web app (`bad_origin`). */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_allowed";
                        } | {
                            /** @enum {string} */
                            error: "not_a_member";
                        } | {
                            /** @enum {string} */
                            error: "bad_origin";
                        };
                    };
                };
                /** @description The workspace has no team with that id, whether or not another workspace does. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "team_not_found";
                        };
                    };
                };
                /** @description The session has no workspace active (`no_active_workspace`), or another than the page shows (`workspace_switched`): another tab switched it. Loading the page again is the fix. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "no_active_workspace";
                        } | {
                            /** @enum {string} */
                            error: "workspace_switched";
                        };
                    };
                };
            };
        };
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/factories": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** The caller's workspace's factories, as the caller sees them */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The factories. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["FactoryList"];
                    };
                };
                /** @description No `x-consola-workspace` header: the request does not say which workspace its page shows. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "invalid_request";
                        };
                    };
                };
                /** @description No session: the person is signed out. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "signed_out";
                        };
                    };
                };
                /** @description The person is not a member of the workspace their session has active, or no longer. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_a_member";
                        };
                    };
                };
                /** @description The session has no workspace active (`no_active_workspace`), or another than the page shows (`workspace_switched`): another tab switched it. Loading the page again is the fix. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "no_active_workspace";
                        } | {
                            /** @enum {string} */
                            error: "workspace_switched";
                        };
                    };
                };
            };
        };
        put?: never;
        /**
         * Make a blank factory, owned by a team
         * @description Its files are stored in Consola, and its first version holds none. Owners and admins may make one for any team, a member for a team they are in.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["NewFactory"];
                };
            };
            responses: {
                /** @description The factory made. */
                201: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Factory"];
                    };
                };
                /** @description The rules refuse the name, or the body is not what the route takes. Or (`invalid_request`): No `x-consola-workspace` header: the request does not say which workspace its page shows. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["InvalidFactory"] | {
                            /** @enum {string} */
                            error: "invalid_request";
                        };
                    };
                };
                /** @description No session: the person is signed out. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "signed_out";
                        };
                    };
                };
                /** @description The person is not a member of the workspace their session has active, or no longer (`not_a_member`), or the change did not come from the web app (`bad_origin`). */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_a_member";
                        } | {
                            /** @enum {string} */
                            error: "bad_origin";
                        };
                    };
                };
                /** @description The workspace has no team with that id that the caller sees: none, or one a member is not in. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "team_not_found";
                        };
                    };
                };
                /** @description Another factory of the workspace has the name, in any case (`name_taken`). Or: The session has no workspace active (`no_active_workspace`), or another than the page shows (`workspace_switched`): another tab switched it. Loading the page again is the fix. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "name_taken";
                        } | {
                            /** @enum {string} */
                            error: "no_active_workspace";
                        } | {
                            /** @enum {string} */
                            error: "workspace_switched";
                        };
                    };
                };
                /** @description The body is not JSON (`Content-Type: application/json`). */
                415: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "unsupported_media_type";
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
    "/api/factories/{factoryId}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** A factory, with its latest version’s files */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    factoryId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The factory and its latest version. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["FactoryWithFiles"];
                    };
                };
                /** @description No `x-consola-workspace` header: the request does not say which workspace its page shows. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "invalid_request";
                        };
                    };
                };
                /** @description No session: the person is signed out. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "signed_out";
                        };
                    };
                };
                /** @description The person is not a member of the workspace their session has active, or no longer. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_a_member";
                        };
                    };
                };
                /** @description The workspace has no factory with that id that the caller sees: none, or one of a team a member is not in. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "factory_not_found";
                        };
                    };
                };
                /** @description The session has no workspace active (`no_active_workspace`), or another than the page shows (`workspace_switched`): another tab switched it. Loading the page again is the fix. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "no_active_workspace";
                        } | {
                            /** @enum {string} */
                            error: "workspace_switched";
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
        /**
         * Rename a factory, or move it to another team
         * @description Whoever sees the factory may rename it. Moving it needs the caller to see the team it moves to as well: owners and admins any team, a member a team they are in. Its versions stay as they are.
         */
        patch: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    factoryId: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["FactoryChange"];
                };
            };
            responses: {
                /** @description The factory, changed. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Factory"];
                    };
                };
                /** @description The rules refuse the name, or the body is not what the route takes: neither a name nor a team is one. Or (`invalid_request`): No `x-consola-workspace` header: the request does not say which workspace its page shows. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["InvalidFactory"] | {
                            /** @enum {string} */
                            error: "invalid_request";
                        };
                    };
                };
                /** @description No session: the person is signed out. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "signed_out";
                        };
                    };
                };
                /** @description The person is not a member of the workspace their session has active, or no longer (`not_a_member`), or the change did not come from the web app (`bad_origin`). */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_a_member";
                        } | {
                            /** @enum {string} */
                            error: "bad_origin";
                        };
                    };
                };
                /** @description The caller sees no such factory (`factory_not_found`), or no such team to move it to (`team_not_found`): none, or one a member is not in. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "factory_not_found";
                        } | {
                            /** @enum {string} */
                            error: "team_not_found";
                        };
                    };
                };
                /** @description Another factory of the workspace has the name, in any case (`name_taken`). Or: The session has no workspace active (`no_active_workspace`), or another than the page shows (`workspace_switched`): another tab switched it. Loading the page again is the fix. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "name_taken";
                        } | {
                            /** @enum {string} */
                            error: "no_active_workspace";
                        } | {
                            /** @enum {string} */
                            error: "workspace_switched";
                        };
                    };
                };
                /** @description The body is not JSON (`Content-Type: application/json`). */
                415: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "unsupported_media_type";
                        };
                    };
                };
            };
        };
        trace?: never;
    };
    "/api/factories/{factoryId}/star": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        /**
         * Star a factory, for the caller alone
         * @description A factory starred already keeps when it was first starred. Every answer about a factory says when the caller starred it (`starredAt`).
         */
        put: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    factoryId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The factory is starred. */
                204: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content?: never;
                };
                /** @description No `x-consola-workspace` header: the request does not say which workspace its page shows. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "invalid_request";
                        };
                    };
                };
                /** @description No session: the person is signed out. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "signed_out";
                        };
                    };
                };
                /** @description The person is not a member of the workspace their session has active, or no longer (`not_a_member`), or the change did not come from the web app (`bad_origin`). */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_a_member";
                        } | {
                            /** @enum {string} */
                            error: "bad_origin";
                        };
                    };
                };
                /** @description The workspace has no factory with that id that the caller sees: none, or one of a team a member is not in. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "factory_not_found";
                        };
                    };
                };
                /** @description The session has no workspace active (`no_active_workspace`), or another than the page shows (`workspace_switched`): another tab switched it. Loading the page again is the fix. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "no_active_workspace";
                        } | {
                            /** @enum {string} */
                            error: "workspace_switched";
                        };
                    };
                };
            };
        };
        post?: never;
        /**
         * Take the caller's star off a factory
         * @description A factory the caller has not starred changes nothing.
         */
        delete: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    factoryId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The factory is not starred. */
                204: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content?: never;
                };
                /** @description No `x-consola-workspace` header: the request does not say which workspace its page shows. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "invalid_request";
                        };
                    };
                };
                /** @description No session: the person is signed out. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "signed_out";
                        };
                    };
                };
                /** @description The person is not a member of the workspace their session has active, or no longer (`not_a_member`), or the change did not come from the web app (`bad_origin`). */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_a_member";
                        } | {
                            /** @enum {string} */
                            error: "bad_origin";
                        };
                    };
                };
                /** @description The workspace has no factory with that id that the caller sees: none, or one of a team a member is not in. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "factory_not_found";
                        };
                    };
                };
                /** @description The session has no workspace active (`no_active_workspace`), or another than the page shows (`workspace_switched`): another tab switched it. Loading the page again is the fix. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "no_active_workspace";
                        } | {
                            /** @enum {string} */
                            error: "workspace_switched";
                        };
                    };
                };
            };
        };
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/factories/{factoryId}/versions/{version}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** One version of a factory's files, an earlier one or the latest */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    factoryId: string;
                    /** @description A version's number: 1 for the blank version a factory is made with. */
                    version: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The version. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["FactoryVersion"];
                    };
                };
                /** @description The version is not a number from 1. Or (`invalid_request`): No `x-consola-workspace` header: the request does not say which workspace its page shows. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "invalid_request";
                        };
                    };
                };
                /** @description No session: the person is signed out. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "signed_out";
                        };
                    };
                };
                /** @description The person is not a member of the workspace their session has active, or no longer. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_a_member";
                        };
                    };
                };
                /** @description The caller sees no such factory (`factory_not_found`), or it has no version with that number (`version_not_found`). */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "factory_not_found";
                        } | {
                            /** @enum {string} */
                            error: "version_not_found";
                        };
                    };
                };
                /** @description The session has no workspace active (`no_active_workspace`), or another than the page shows (`workspace_switched`): another tab switched it. Loading the page again is the fix. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "no_active_workspace";
                        } | {
                            /** @enum {string} */
                            error: "workspace_switched";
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
    "/api/factories/{factoryId}/versions": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Save a factory's files as its next version
         * @description The files must be an agent team factory-spec's `checkAgentTeamFiles` finds no problem in (`factory.yml`, `agents/<name>/agent.md`, `automations/<name>/automation.md`, `skills/<name>/…`; a file of the old steps format is refused), and `baseVersion` must still be the latest version. Whoever sees the factory may save it.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    factoryId: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["NewFactoryVersion"];
                };
            };
            responses: {
                /** @description The version saved. */
                201: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["SavedFactoryVersion"];
                    };
                };
                /** @description The files are refused, each problem naming its file (`invalid_files`), or the body is not what the route takes. Or (`invalid_request`): No `x-consola-workspace` header: the request does not say which workspace its page shows. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["InvalidFiles"] | {
                            /** @enum {string} */
                            error: "invalid_request";
                        };
                    };
                };
                /** @description No session: the person is signed out. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "signed_out";
                        };
                    };
                };
                /** @description The person is not a member of the workspace their session has active, or no longer (`not_a_member`), or the change did not come from the web app (`bad_origin`). */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_a_member";
                        } | {
                            /** @enum {string} */
                            error: "bad_origin";
                        };
                    };
                };
                /** @description The workspace has no factory with that id that the caller sees: none, or one of a team a member is not in. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "factory_not_found";
                        };
                    };
                };
                /** @description The factory has a newer version than the one the files were edited from (`version_moved`). Or: The session has no workspace active (`no_active_workspace`), or another than the page shows (`workspace_switched`): another tab switched it. Loading the page again is the fix. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["VersionMoved"] | {
                            /** @enum {string} */
                            error: "no_active_workspace";
                        } | {
                            /** @enum {string} */
                            error: "workspace_switched";
                        };
                    };
                };
                /** @description The body is larger than any factory’s files can be. */
                413: {
                    headers: {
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
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "unsupported_media_type";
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
    "/api/factory-templates": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * The ready-made factory files a person can start from
         * @description The same for every workspace. A template’s files reach a factory only through `POST /api/factories/{factoryId}/versions`, which checks them as any other files.
         */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The templates. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["FactoryTemplate"][];
                    };
                };
                /** @description No `x-consola-workspace` header: the request does not say which workspace its page shows. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "invalid_request";
                        };
                    };
                };
                /** @description No session: the person is signed out. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "signed_out";
                        };
                    };
                };
                /** @description The person is not a member of the workspace their session has active, or no longer. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_a_member";
                        };
                    };
                };
                /** @description The session has no workspace active (`no_active_workspace`), or another than the page shows (`workspace_switched`): another tab switched it. Loading the page again is the fix. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "no_active_workspace";
                        } | {
                            /** @enum {string} */
                            error: "workspace_switched";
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
    "/api/runs": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * The runs the caller sees, newest first
         * @description Filters combine; the values of one filter are alternatives.
         */
        get: {
            parameters: {
                query?: {
                    /** @description Only runs in one of these phases. Repeat it for several. */
                    phase?: components["schemas"]["Phase"][];
                    /** @description Only this factory's runs; one the caller does not see gives an empty page. */
                    factoryId?: string;
                    /** @description Only runs of the factories this team owns now. */
                    teamId?: string;
                    /** @description `true`: only runs the caller started. */
                    mine?: "true" | "false";
                    /** @description Text the title holds, in any case. */
                    q?: string;
                    /** @description The page before's `nextCursor`. */
                    cursor?: string;
                    limit?: number;
                };
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description A page of runs, the counts and what the filters offer. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["RunList"];
                    };
                };
                /** @description A phase Consola does not know, a cursor it did not give, a `limit` out of range or a `q` too long. Or (`invalid_request`): No `x-consola-workspace` header: the request does not say which workspace its page shows. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "invalid_request";
                        };
                    };
                };
                /** @description No session: the person is signed out. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "signed_out";
                        };
                    };
                };
                /** @description The person is not a member of the workspace their session has active, or no longer. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_a_member";
                        };
                    };
                };
                /** @description The session has no workspace active (`no_active_workspace`), or another than the page shows (`workspace_switched`): another tab switched it. Loading the page again is the fix. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "no_active_workspace";
                        } | {
                            /** @enum {string} */
                            error: "workspace_switched";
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
    "/api/runs/{runId}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** One run: its first agent, its request, its conversation and its team’s agents */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    runId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The run. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["RunDetail"];
                    };
                };
                /** @description No `x-consola-workspace` header: the request does not say which workspace its page shows. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "invalid_request";
                        };
                    };
                };
                /** @description No session: the person is signed out. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "signed_out";
                        };
                    };
                };
                /** @description The person is not a member of the workspace their session has active, or no longer. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_a_member";
                        };
                    };
                };
                /** @description The workspace has no run with that id that the caller sees: none, one of a factory of a team a member is not in, or another person’s private run. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "run_not_found";
                        };
                    };
                };
                /** @description The session has no workspace active (`no_active_workspace`), or another than the page shows (`workspace_switched`): another tab switched it. Loading the page again is the fix. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "no_active_workspace";
                        } | {
                            /** @enum {string} */
                            error: "workspace_switched";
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
    "/api/cloud-sessions/options": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** What a new session in the workspace can start on */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Where a session can start, and with what. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["CloudSessionOptions"];
                    };
                };
                /** @description No `x-consola-workspace` header: the request does not say which workspace its page shows. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "invalid_request";
                        };
                    };
                };
                /** @description No session: the person is signed out. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "signed_out";
                        };
                    };
                };
                /** @description The person is not a member of the workspace their session has active, or no longer. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_a_member";
                        };
                    };
                };
                /** @description The session has no workspace active (`no_active_workspace`), or another than the page shows (`workspace_switched`): another tab switched it. Loading the page again is the fix. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "no_active_workspace";
                        } | {
                            /** @enum {string} */
                            error: "workspace_switched";
                        };
                    };
                };
                /** @description No runner is configured or online for the workspace (`no_runner`), or GitHub did not answer, so the repositories could not be read (`github_unavailable`). */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "no_runner";
                        } | {
                            /** @enum {string} */
                            error: "github_unavailable";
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
    "/api/cloud-sessions": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * The caller's own cloud sessions, newest first (an agent run is listed with the runs)
         * @description A person's session is theirs alone; an agent run, which an automation started, is seen by every member of the workspace.
         */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The sessions. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["CloudSession"][];
                    };
                };
                /** @description No `x-consola-workspace` header: the request does not say which workspace its page shows. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "invalid_request";
                        };
                    };
                };
                /** @description No session: the person is signed out. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "signed_out";
                        };
                    };
                };
                /** @description The person is not a member of the workspace their session has active, or no longer. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_a_member";
                        };
                    };
                };
                /** @description The session has no workspace active (`no_active_workspace`), or another than the page shows (`workspace_switched`): another tab switched it. Loading the page again is the fix. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "no_active_workspace";
                        } | {
                            /** @enum {string} */
                            error: "workspace_switched";
                        };
                    };
                };
            };
        };
        put?: never;
        /**
         * Start a cloud session on a runner: the workspace’s own, or one of the shared pool
         * @description Nothing is recorded or sent unless a runner is online, the repository is one a session may start on, the workspace has a model key for the harness, and a runner runs it. The session starts as `starting`, and says why it still waits (`waiting`); its runner moves it on.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["NewCloudSession"];
                };
            };
            responses: {
                /** @description The session, recorded and handed on. */
                201: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["CloudSession"];
                    };
                };
                /** @description The repository is not one a session may start on (`repository_not_offered`), no runner runs the harness (`harness_not_offered`), or the body is not exactly `{ repository, harness }`, each valid (`invalid_request`). Or (`invalid_request`): No `x-consola-workspace` header: the request does not say which workspace its page shows. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "repository_not_offered";
                        } | {
                            /** @enum {string} */
                            error: "harness_not_offered";
                        } | {
                            /** @enum {string} */
                            error: "invalid_request";
                        };
                    };
                };
                /** @description No session: the person is signed out. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "signed_out";
                        };
                    };
                };
                /** @description The person is not a member of the workspace their session has active, or no longer (`not_a_member`), or the change did not come from the web app (`bad_origin`). */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_a_member";
                        } | {
                            /** @enum {string} */
                            error: "bad_origin";
                        };
                    };
                };
                /** @description The workspace has no model key for the harness (`no_model_key`, naming it): nothing was recorded. Or: The session has no workspace active (`no_active_workspace`), or another than the page shows (`workspace_switched`): another tab switched it. Loading the page again is the fix. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "no_model_key";
                            /**
                             * @description The harness the workspace has no key for.
                             * @enum {string}
                             */
                            harness: "claude" | "codex";
                        } | {
                            /** @enum {string} */
                            error: "no_active_workspace";
                        } | {
                            /** @enum {string} */
                            error: "workspace_switched";
                        };
                    };
                };
                /** @description The body is not JSON (`Content-Type: application/json`). */
                415: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "unsupported_media_type";
                        };
                    };
                };
                /** @description No runner is configured or online for the workspace (`no_runner`), or GitHub did not answer when the repository had to be checked (`github_unavailable`): nothing was recorded. */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "no_runner";
                        } | {
                            /** @enum {string} */
                            error: "github_unavailable";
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
    "/api/cloud-sessions/{sessionId}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** One of the caller’s own cloud sessions, or one of the workspace’s agent runs */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    sessionId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The session. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["CloudSession"];
                    };
                };
                /** @description No `x-consola-workspace` header: the request does not say which workspace its page shows. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "invalid_request";
                        };
                    };
                };
                /** @description No session: the person is signed out. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "signed_out";
                        };
                    };
                };
                /** @description The person is not a member of the workspace their session has active, or no longer. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_a_member";
                        };
                    };
                };
                /** @description The caller sees no such session: none, another person's or another workspace's, as if it did not exist. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_found";
                        };
                    };
                };
                /** @description The session has no workspace active (`no_active_workspace`), or another than the page shows (`workspace_switched`): another tab switched it. Loading the page again is the fix. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "no_active_workspace";
                        } | {
                            /** @enum {string} */
                            error: "workspace_switched";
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
    "/api/cloud-sessions/{sessionId}/record": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * The record of one of the caller's own cloud sessions, or of one of the workspace's agent runs
         * @description What Consola keeps of the session's conversation once its sandbox stops: its runner copies it out as the session runs, and seals it when it ends. A `sealed` or `unreadable` record never changes. `none` and `copying` may: read again while the session runs, and for a grace period after it ends (a few minutes), then stop, since either can stay so for good (a runner that never connects again). A `sealed` answer has an `ETag` and is `Cache-Control: private, immutable`, so a read that names it (`If-None-Match`) is 304, with no body.
         */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    sessionId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The session's record, as Consola holds it. */
                200: {
                    headers: {
                        /** @description A sealed record's tag, which a later read names in `If-None-Match`. */
                        ETag?: string;
                        /** @description A sealed record never changes; it is kept by the browser alone. */
                        "Cache-Control"?: "private, immutable";
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["CloudSessionRecord"];
                    };
                };
                /** @description The sealed record the request names by its tag (`If-None-Match`) is unchanged, as a sealed record always is: no body. */
                304: {
                    headers: {
                        /** @description A sealed record's tag, which a later read names in `If-None-Match`. */
                        ETag?: string;
                        /** @description A sealed record never changes; it is kept by the browser alone. */
                        "Cache-Control"?: "private, immutable";
                        [name: string]: unknown;
                    };
                    content?: never;
                };
                /** @description No `x-consola-workspace` header: the request does not say which workspace its page shows. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "invalid_request";
                        };
                    };
                };
                /** @description No session: the person is signed out. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "signed_out";
                        };
                    };
                };
                /** @description The person is not a member of the workspace their session has active, or no longer. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_a_member";
                        };
                    };
                };
                /** @description The caller sees no such session: none, another person's or another workspace's, as if it did not exist. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_found";
                        };
                    };
                };
                /** @description The session has no workspace active (`no_active_workspace`), or another than the page shows (`workspace_switched`): another tab switched it. Loading the page again is the fix. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "no_active_workspace";
                        } | {
                            /** @enum {string} */
                            error: "workspace_switched";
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
    "/api/cloud-sessions/{sessionId}/stop": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Stop one of the caller’s own cloud sessions, or one of the workspace’s agent runs
         * @description The session ends at once, whether or not a runner holds it or can be told. The runner that holds it is told on its next poll or renewal; a start still in line leaves the line. Stopping an ended session changes nothing.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    sessionId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The session, ended: `stopped`, or the end it had already. */
                202: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["CloudSession"];
                    };
                };
                /** @description No `x-consola-workspace` header: the request does not say which workspace its page shows. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "invalid_request";
                        };
                    };
                };
                /** @description No session: the person is signed out. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "signed_out";
                        };
                    };
                };
                /** @description The person is not a member of the workspace their session has active, or no longer (`not_a_member`), or the change did not come from the web app (`bad_origin`). */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_a_member";
                        } | {
                            /** @enum {string} */
                            error: "bad_origin";
                        };
                    };
                };
                /** @description The caller sees no such session: none, another person's or another workspace's, as if it did not exist. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_found";
                        };
                    };
                };
                /** @description The session has no workspace active (`no_active_workspace`), or another than the page shows (`workspace_switched`): another tab switched it. Loading the page again is the fix. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "no_active_workspace";
                        } | {
                            /** @enum {string} */
                            error: "workspace_switched";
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
    "/api/cloud-sessions/{sessionId}/pass": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * A pass to a running session the caller sees: their own, or an agent run of the workspace
         * @description The pass lasts five minutes (the runner protocol's cap); ask for another when it runs out. No answer of the route is kept by a cache (`Cache-Control: no-store`) but the refusals before it runs: `requireCaller`'s and the origin check's.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    sessionId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The pass, and the host it opens. */
                200: {
                    headers: {
                        /** @description Never kept by a cache. */
                        "Cache-Control"?: "no-store";
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["CloudSessionPass"];
                    };
                };
                /** @description No `x-consola-workspace` header: the request does not say which workspace its page shows. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "invalid_request";
                        };
                    };
                };
                /** @description No session: the person is signed out. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "signed_out";
                        };
                    };
                };
                /** @description The person is not a member of the workspace their session has active, or no longer (`not_a_member`), or the change did not come from the web app (`bad_origin`). */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_a_member";
                        } | {
                            /** @enum {string} */
                            error: "bad_origin";
                        };
                    };
                };
                /** @description The caller sees no such running session whose host has an address: none, one still starting or ended, another person's or another workspace's. */
                404: {
                    headers: {
                        /** @description Never kept by a cache. */
                        "Cache-Control"?: "no-store";
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_found";
                        };
                    };
                };
                /** @description The session has no workspace active (`no_active_workspace`), or another than the page shows (`workspace_switched`): another tab switched it. Loading the page again is the fix. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "no_active_workspace";
                        } | {
                            /** @enum {string} */
                            error: "workspace_switched";
                        };
                    };
                };
                /** @description Consola has no pass key here, and so no runner (`no_runner`). */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "no_runner";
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
    "/api/cloud-sessions/{sessionId}/app-documents/{attachmentId}/address": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Where the page may load an MCP app document of an ended session the caller sees: their own, or an agent run of the workspace
         * @description For a document the session's sealed record keeps (the copy its runner carried out of the sandbox), never one fetched from the sandbox. Each answer carries a new grant, so the route is a change and sits behind the origin check. No answer of the route is kept by a cache (`Cache-Control: no-store`) but the refusals before it runs: `requireCaller`'s and the origin check's.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    sessionId: string;
                    attachmentId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The document's address, with its grant. */
                200: {
                    headers: {
                        /** @description Never kept by a cache. */
                        "Cache-Control"?: "no-store";
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["CloudSessionAppDocumentAddress"];
                    };
                };
                /** @description No `x-consola-workspace` header: the request does not say which workspace its page shows. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "invalid_request";
                        };
                    };
                };
                /** @description No session: the person is signed out. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "signed_out";
                        };
                    };
                };
                /** @description The person is not a member of the workspace their session has active, or no longer (`not_a_member`), or the change did not come from the web app (`bad_origin`). */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_a_member";
                        } | {
                            /** @enum {string} */
                            error: "bad_origin";
                        };
                    };
                };
                /** @description The caller sees no such session, or its record keeps no document under that id: none sealed, one left out of it, another id. The tool shows as a plain row. */
                404: {
                    headers: {
                        /** @description Never kept by a cache. */
                        "Cache-Control"?: "no-store";
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_found";
                        };
                    };
                };
                /** @description The session has no workspace active (`no_active_workspace`), or another than the page shows (`workspace_switched`): another tab switched it. Loading the page again is the fix. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "no_active_workspace";
                        } | {
                            /** @enum {string} */
                            error: "workspace_switched";
                        };
                    };
                };
                /** @description This deployment serves no app documents: no `APP_DOCUMENTS_URL`, or no pass key to sign a grant with. */
                503: {
                    headers: {
                        /** @description Never kept by a cache. */
                        "Cache-Control"?: "no-store";
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "no_app_origin";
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
    "/api/cloud-sessions/{sessionId}/links": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * The sandbox links of one of the caller's own cloud sessions
         * @description Each port the session's agent asked a link for (42.49, CON-217), as its runner exposed it, by port: its origin at the session gateway, who may open it, when it ends and whether the caller may share it. No answer of the route is kept by a cache (`Cache-Control: no-store`) but the refusals before it runs.
         */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    sessionId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The session's links. */
                200: {
                    headers: {
                        /** @description Never kept by a cache. */
                        "Cache-Control"?: "no-store";
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["SandboxLinks"];
                    };
                };
                /** @description No `x-consola-workspace` header: the request does not say which workspace its page shows. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "invalid_request";
                        };
                    };
                };
                /** @description No session: the person is signed out. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "signed_out";
                        };
                    };
                };
                /** @description The person is not a member of the workspace their session has active, or no longer. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_a_member";
                        };
                    };
                };
                /** @description The caller sees no such session: none, another person's or another workspace's. */
                404: {
                    headers: {
                        /** @description Never kept by a cache. */
                        "Cache-Control"?: "no-store";
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_found";
                        };
                    };
                };
                /** @description The session has no workspace active (`no_active_workspace`), or another than the page shows (`workspace_switched`): another tab switched it. Loading the page again is the fix. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "no_active_workspace";
                        } | {
                            /** @enum {string} */
                            error: "workspace_switched";
                        };
                    };
                };
                /** @description This deployment serves no sandbox links: no `SANDBOX_LINKS_URL` (or, for an address, no pass key to sign a grant with). */
                503: {
                    headers: {
                        /** @description Never kept by a cache. */
                        "Cache-Control"?: "no-store";
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "no_link_origin";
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
    "/api/cloud-sessions/{sessionId}/links/{port}/scope": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        /**
         * Set who may open a link of the caller's own running session
         * @description The session's person alone chooses, on the link's card: the agent never does. Sharing with the workspace lets every member open it until the session ends; `person` takes that back. No answer of the route is kept by a cache (`Cache-Control: no-store`) but the refusals before it runs.
         */
        put: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    sessionId: string;
                    /** @description The port, in decimal, from 1 to 65535. Any other text names no link (404). */
                    port: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["SandboxLinkScopeChange"];
                };
            };
            responses: {
                /** @description The link, as it now is. */
                200: {
                    headers: {
                        /** @description Never kept by a cache. */
                        "Cache-Control"?: "no-store";
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["SandboxLink"];
                    };
                };
                /** @description The body is not exactly `{ scope }`, `person` or `workspace` (`invalid_request`). Or (`invalid_request`): No `x-consola-workspace` header: the request does not say which workspace its page shows. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "invalid_request";
                        };
                    };
                };
                /** @description No session: the person is signed out. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "signed_out";
                        };
                    };
                };
                /** @description The person is not a member of the workspace their session has active, or no longer (`not_a_member`), or the change did not come from the web app (`bad_origin`). */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_a_member";
                        } | {
                            /** @enum {string} */
                            error: "bad_origin";
                        };
                    };
                };
                /** @description The caller's own sessions hold no such link: no such session, another person's, or no link on that port. */
                404: {
                    headers: {
                        /** @description Never kept by a cache. */
                        "Cache-Control"?: "no-store";
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_found";
                        };
                    };
                };
                /** @description The session has ended, and its links with it (`link_ended`). Or: The session has no workspace active (`no_active_workspace`), or another than the page shows (`workspace_switched`): another tab switched it. Loading the page again is the fix. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "link_ended";
                        } | {
                            /** @enum {string} */
                            error: "no_active_workspace";
                        } | {
                            /** @enum {string} */
                            error: "workspace_switched";
                        };
                    };
                };
                /** @description The body is not JSON (`Content-Type: application/json`). */
                415: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "unsupported_media_type";
                        };
                    };
                };
                /** @description This deployment serves no sandbox links: no `SANDBOX_LINKS_URL` (or, for an address, no pass key to sign a grant with). */
                503: {
                    headers: {
                        /** @description Never kept by a cache. */
                        "Cache-Control"?: "no-store";
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "no_link_origin";
                        };
                    };
                };
            };
        };
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/cloud-sessions/{sessionId}/links/{port}/address": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Where the caller may open a sandbox link now
         * @description For a running session's link the caller may open: the session's person, or anyone in its workspace once the person shared it. Each answer carries a new grant, so the route is a change and sits behind the origin check. No answer of the route is kept by a cache (`Cache-Control: no-store`) but the refusals before it runs.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    sessionId: string;
                    /** @description The port, in decimal, from 1 to 65535. Any other text names no link (404). */
                    port: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The link's address, with its grant. */
                200: {
                    headers: {
                        /** @description Never kept by a cache. */
                        "Cache-Control"?: "no-store";
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["SandboxLinkAddress"];
                    };
                };
                /** @description No `x-consola-workspace` header: the request does not say which workspace its page shows. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "invalid_request";
                        };
                    };
                };
                /** @description No session: the person is signed out. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "signed_out";
                        };
                    };
                };
                /** @description The person is not a member of the workspace their session has active, or no longer (`not_a_member`), or the change did not come from the web app (`bad_origin`). */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_a_member";
                        } | {
                            /** @enum {string} */
                            error: "bad_origin";
                        };
                    };
                };
                /** @description No link the caller may open now: no such session or link, the session ended, another workspace's, or one shared with nobody but its person. */
                404: {
                    headers: {
                        /** @description Never kept by a cache. */
                        "Cache-Control"?: "no-store";
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_found";
                        };
                    };
                };
                /** @description The session has no workspace active (`no_active_workspace`), or another than the page shows (`workspace_switched`): another tab switched it. Loading the page again is the fix. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "no_active_workspace";
                        } | {
                            /** @enum {string} */
                            error: "workspace_switched";
                        };
                    };
                };
                /** @description This deployment serves no sandbox links: no `SANDBOX_LINKS_URL` (or, for an address, no pass key to sign a grant with). */
                503: {
                    headers: {
                        /** @description Never kept by a cache. */
                        "Cache-Control"?: "no-store";
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "no_link_origin";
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
    "/api/factories/{factoryId}/sessions": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Start a session with a factory, for its orchestrator, private to the caller
         * @description Every check comes before anything is recorded or sent: the message, the factory seen, the factory's team and orchestrator, its servers (each resolves, and the run can reach it), whether its repository and its orchestrator's harness can start (a runner online, the repository one a session may start on, a model key for the harness and a runner that runs it), and the plugins installed for the workspace. The session and its run are the caller's alone, and saved together before a runner hears of them: when they cannot be saved, nothing starts (`not_saved`). A start that could not be handed on is still 201, with the session `failed` (`runner_unreachable`), and so is one whose way to its servers could not be made (`connections_unresolved`, why in `error`).
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    factoryId: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["NewFactorySession"];
                };
            };
            responses: {
                /** @description The session, recorded and handed on, with why it still waits. */
                201: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["CloudSession"];
                    };
                };
                /** @description The message is refused (`invalid_text`: `empty`, `too_long` or `invalid`), the factory's repository is not one a session may start on (`repository_not_offered`), no runner runs its orchestrator's harness (`harness_not_offered`), or the body is not `{ text }`. Or (`invalid_request`): No `x-consola-workspace` header: the request does not say which workspace its page shows. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "invalid_text";
                            /** @enum {string} */
                            problem: "empty" | "too_long" | "invalid";
                        } | {
                            /** @enum {string} */
                            error: "repository_not_offered";
                        } | {
                            /** @enum {string} */
                            error: "harness_not_offered";
                        } | {
                            /** @enum {string} */
                            error: "invalid_request";
                        };
                    };
                };
                /** @description No session: the person is signed out. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "signed_out";
                        };
                    };
                };
                /** @description The person is not a member of the workspace their session has active, or no longer (`not_a_member`), or the change did not come from the web app (`bad_origin`). */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_a_member";
                        } | {
                            /** @enum {string} */
                            error: "bad_origin";
                        };
                    };
                };
                /** @description The workspace has no factory with that id that the caller sees: none, or one of a team a member is not in. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "factory_not_found";
                        };
                    };
                };
                /** @description The factory's latest files hold no agent team with no issues and an orchestrator (`no_orchestrator`), a server one of its agents names does not resolve or cannot be reached by the run (`connections_unresolved`, the first problem in `message`), Consola could not compose a start the runner reads from its files (`agent_run_invalid`), or the workspace has no model key for its orchestrator's harness (`no_model_key`, naming it). Nothing was recorded. Or: The session has no workspace active (`no_active_workspace`), or another than the page shows (`workspace_switched`): another tab switched it. Loading the page again is the fix. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "no_orchestrator";
                        } | {
                            /** @enum {string} */
                            error: "connections_unresolved";
                            message: string;
                        } | {
                            /** @enum {string} */
                            error: "agent_run_invalid";
                        } | {
                            /** @enum {string} */
                            error: "no_model_key";
                            /**
                             * @description The harness the workspace has no key for.
                             * @enum {string}
                             */
                            harness: "claude" | "codex";
                        } | {
                            /** @enum {string} */
                            error: "no_active_workspace";
                        } | {
                            /** @enum {string} */
                            error: "workspace_switched";
                        };
                    };
                };
                /** @description The body is not JSON (`Content-Type: application/json`). */
                415: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "unsupported_media_type";
                        };
                    };
                };
                /** @description No runner is configured or online for the workspace (`no_runner`), GitHub did not answer when the repository had to be checked (`github_unavailable`), the plugins installed for the workspace could not be read (`plugins_unread`), or the session and its run could not be saved (`not_saved`): nothing was recorded, and nothing was sent. */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "no_runner";
                        } | {
                            /** @enum {string} */
                            error: "github_unavailable";
                        } | {
                            /** @enum {string} */
                            error: "plugins_unread";
                        } | {
                            /** @enum {string} */
                            error: "not_saved";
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
    "/api/connections": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * What my session's active workspace is connected to
         * @description Any member may read it; `canManage` says whether they may change it. Takes `x-consola-workspace`.
         */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The workspace’s connections. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Connections"];
                    };
                };
                /** @description No `x-consola-workspace` header: the request does not say which workspace its page shows. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "invalid_request";
                        };
                    };
                };
                /** @description No session: the person is signed out. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "signed_out";
                        };
                    };
                };
                /** @description The person is not a member of the workspace their session has active, or no longer. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_a_member";
                        };
                    };
                };
                /** @description The session has no workspace active (`no_active_workspace`), or another than the page shows (`workspace_switched`): another tab switched it. Loading the page again is the fix. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "no_active_workspace";
                        } | {
                            /** @enum {string} */
                            error: "workspace_switched";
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
    "/api/connections/github/install": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Start connecting GitHub to my active workspace
         * @description The addresses on GitHub a Connect goes to, each carrying one state signed for this person in this session. Only an owner or admin may. No cache keeps the answer (`Cache-Control: no-store`).
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Where to send the person. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["GitHubInstallAddress"];
                    };
                };
                /** @description No `x-consola-workspace` header: the request does not say which workspace its page shows. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "invalid_request";
                        };
                    };
                };
                /** @description No session: the person is signed out. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "signed_out";
                        };
                    };
                };
                /** @description The person is not a member of the workspace their session has active (`not_a_member`), is not an owner or admin of it (`not_allowed`), or the request did not come from the web app (`bad_origin`). */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_a_member";
                        } | {
                            /** @enum {string} */
                            error: "not_allowed";
                        } | {
                            /** @enum {string} */
                            error: "bad_origin";
                        };
                    };
                };
                /** @description The session has no workspace active (`no_active_workspace`), or another than the page shows (`workspace_switched`): another tab switched it. Loading the page again is the fix. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "no_active_workspace";
                        } | {
                            /** @enum {string} */
                            error: "workspace_switched";
                        };
                    };
                };
                /** @description This server has no GitHub App settings. */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "github_not_configured";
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
    "/api/github/callback": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * Where GitHub sends a person back after signing in or installing the app
         * @description The GitHub App’s callback URL, reached by a browser redirect from GitHub with `state`, `code`, `installation_id`, `setup_action` or `error`. It never answers JSON. Back from installing the app (an `installation_id`), it records the installation. Back from signing in (no `installation_id`), it asks GitHub for the installations the person administers that this workspace does not hold: with one no workspace holds, the page offers them (`choose`, with a signed `choice`); with only ones other workspaces hold, the page says so (`taken_elsewhere`, with a signed `choice` naming them); with none, the person goes on to install the app. Otherwise it redirects to the web app’s Settings, on its Connections page, with how the Connect ended in `?github=`: one of `choose`, `taken_elsewhere`, `connected`, `already_connected`, `requested`, `cancelled`, `bad_state`, `expired`, `not_allowed`, `code_refused`, `not_installer`, `not_account_admin`, `taken`, `invalid`, `unavailable`, `not_configured`, `signed_out`.
         */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description To `<PUBLIC_URL>/?github=<result>#/settings/connections`, with `&choice=<a signed choice>` when the result is `choose` or `taken_elsewhere`; or on to the app’s install page on GitHub, with a fresh state, when the person signed in and administers no installation this workspace does not hold already. */
                302: {
                    headers: {
                        location: string;
                        [name: string]: unknown;
                    };
                    content?: never;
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
    "/api/connections/github/choice": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * The installations I may choose to connect, once GitHub sent me back from signing in
         * @description Reads a signed choice: the installations of the app on accounts the person administers, which no workspace held when GitHub sent them back. Only for the session that signed in, within a few minutes, in the workspace the Connect was for, and for an owner or admin. Takes `x-consola-workspace`.
         */
        get: {
            parameters: {
                query: {
                    /** @description The signed choice the callback sent the page back with (`&choice=`). */
                    choice: string;
                };
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The candidates, in the order GitHub listed them. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["GitHubChoice"];
                    };
                };
                /** @description No choice (`invalid_request`), or one that is not this session’s: not one Consola signed, or another session’s, another person’s above all (`bad_choice`). Or: No `x-consola-workspace` header: the request does not say which workspace its page shows. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "invalid_request";
                        } | {
                            /** @enum {string} */
                            error: "bad_choice";
                        };
                    };
                };
                /** @description No session: the person is signed out. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "signed_out";
                        };
                    };
                };
                /** @description The person is not a member of the workspace their session has active (`not_a_member`), or not an owner or admin of it (`not_allowed`). */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_a_member";
                        } | {
                            /** @enum {string} */
                            error: "not_allowed";
                        };
                    };
                };
                /** @description The choice was made for another workspace than the session has active now (`choice_for_another_workspace`). Or: The session has no workspace active (`no_active_workspace`), or another than the page shows (`workspace_switched`): another tab switched it. Loading the page again is the fix. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "choice_for_another_workspace";
                        } | {
                            /** @enum {string} */
                            error: "no_active_workspace";
                        } | {
                            /** @enum {string} */
                            error: "workspace_switched";
                        };
                    };
                };
                /** @description The choice’s few minutes are over: connecting again makes a new one. */
                410: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "choice_expired";
                        };
                    };
                };
            };
        };
        put?: never;
        /**
         * Connect the installation I chose to my active workspace
         * @description Connects one of a signed choice’s candidates, as a fresh install connects one. Everything that can change is checked again, in order: the choice (this session’s, in time, for this workspace), that the installation is one of its candidates, that the person is still an owner or admin, and that no other workspace holds it.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": {
                        /** @description The signed choice, as the page read it. */
                        choice: string;
                        /** @description The installation chosen, by its id on GitHub: one of the choice’s. */
                        installationId: number;
                    };
                };
            };
            responses: {
                /** @description The installation is the workspace’s. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["GitHubChoiceConnected"];
                    };
                };
                /** @description No choice or installation id (`invalid_request`), a choice that is not this session’s (`bad_choice`), or an installation it does not offer (`not_a_candidate`). Or: No `x-consola-workspace` header: the request does not say which workspace its page shows. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "invalid_request";
                        } | {
                            /** @enum {string} */
                            error: "bad_choice";
                        } | {
                            /** @enum {string} */
                            error: "not_a_candidate";
                        };
                    };
                };
                /** @description No session: the person is signed out. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "signed_out";
                        };
                    };
                };
                /** @description The person is not a member of the workspace their session has active (`not_a_member`), is not an owner or admin of it (`not_allowed`), or the request did not come from the web app (`bad_origin`). */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_a_member";
                        } | {
                            /** @enum {string} */
                            error: "not_allowed";
                        } | {
                            /** @enum {string} */
                            error: "bad_origin";
                        };
                    };
                };
                /** @description The choice was made for another workspace than the session has active now (`choice_for_another_workspace`), or another workspace holds the installation (`installation_taken`). Or: The session has no workspace active (`no_active_workspace`), or another than the page shows (`workspace_switched`): another tab switched it. Loading the page again is the fix. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "choice_for_another_workspace";
                        } | {
                            /** @enum {string} */
                            error: "installation_taken";
                        } | {
                            /** @enum {string} */
                            error: "no_active_workspace";
                        } | {
                            /** @enum {string} */
                            error: "workspace_switched";
                        };
                    };
                };
                /** @description The choice’s few minutes are over: connecting again makes a new one. */
                410: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "choice_expired";
                        };
                    };
                };
                /** @description The body is not JSON (`Content-Type: application/json`). */
                415: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "unsupported_media_type";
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
    "/api/connections/github/installations/{installationId}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post?: never;
        /**
         * Disconnect a GitHub installation from my active workspace
         * @description Removes the workspace’s record. The app stays installed on GitHub until someone uninstalls it there (`settingsUrl`). Only an owner or admin may.
         */
        delete: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    /** @description The installation’s id on GitHub, a positive whole number. */
                    installationId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Disconnected. */
                204: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content?: never;
                };
                /** @description No `x-consola-workspace` header, or the id is not a GitHub id. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "invalid_request";
                        };
                    };
                };
                /** @description No session: the person is signed out. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "signed_out";
                        };
                    };
                };
                /** @description The person is not a member of the workspace their session has active (`not_a_member`), is not an owner or admin of it (`not_allowed`), or the request did not come from the web app (`bad_origin`). */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_a_member";
                        } | {
                            /** @enum {string} */
                            error: "not_allowed";
                        } | {
                            /** @enum {string} */
                            error: "bad_origin";
                        };
                    };
                };
                /** @description The workspace holds no installation with that id, whether or not another does. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "installation_not_found";
                        };
                    };
                };
                /** @description The session has no workspace active (`no_active_workspace`), or another than the page shows (`workspace_switched`): another tab switched it. Loading the page again is the fix. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "no_active_workspace";
                        } | {
                            /** @enum {string} */
                            error: "workspace_switched";
                        };
                    };
                };
            };
        };
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/github/webhooks": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Receive one of the GitHub App’s webhook deliveries
         * @description The GitHub App’s webhook URL. GitHub calls it, with no session and no Origin, so it is outside the origin check. The body is GitHub’s event payload as JSON, read as raw bytes and checked against `X-Hub-Signature-256` (HMAC-SHA256 under the app’s webhook secret, compared in constant time) before anything else is read; `X-GitHub-Event` names the event and `X-GitHub-Delivery` is GitHub’s id of the delivery, which it keeps when it sends a delivery again. The event is recorded for the workspace that holds its installation, once per delivery id, and an event recorded now starts the agent runs its factories’ teams fire.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Answered. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["GitHubWebhookPong"];
                    };
                };
                /** @description Recorded. */
                201: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["GitHubWebhookRecorded"];
                    };
                };
                /** @description Signed, but a header or the body is not what GitHub sends. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "invalid_delivery";
                        };
                    };
                };
                /** @description No `X-Hub-Signature-256`, or not GitHub’s signature over this body. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "bad_signature";
                        };
                    };
                };
                /** @description The workspace had this delivery already: sent again, or replayed. Nothing changed. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "duplicate_delivery";
                        };
                    };
                };
                /** @description Over the 26214400 bytes (25 MB) GitHub puts in a delivery at most. */
                413: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "too_large";
                        };
                    };
                };
                /** @description Dropped: the event came through an installation no workspace holds, or through none. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "unknown_installation";
                        } | {
                            /** @enum {string} */
                            error: "no_installation";
                        };
                    };
                };
                /** @description This server has no webhook secret (`GITHUB_WEBHOOK_SECRET`, `webhooks_not_configured`), or its database did not answer (`unavailable`): GitHub’s Redeliver sends it again. */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "webhooks_not_configured";
                        } | {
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
    "/api/factories/{factoryId}/slack": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * A factory’s Slack app
         * @description Where the factory’s Slack app stands, its handle and Slack workspace, and the manifest and addresses it is set up with. Any member who sees the factory may read it.
         */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    factoryId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The factory’s Slack app. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["SlackAppStatus"];
                    };
                };
                /** @description No `x-consola-workspace` header: the request does not say which workspace its page shows. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "invalid_request";
                        };
                    };
                };
                /** @description No session: the person is signed out. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "signed_out";
                        };
                    };
                };
                /** @description The person is not a member of the workspace their session has active, or no longer. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_a_member";
                        };
                    };
                };
                /** @description The workspace has no factory with that id that the caller sees: none, or one of a team a member is not in. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "factory_not_found";
                        };
                    };
                };
                /** @description The session has no workspace active (`no_active_workspace`), or another than the page shows (`workspace_switched`): another tab switched it. Loading the page again is the fix. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "no_active_workspace";
                        } | {
                            /** @enum {string} */
                            error: "workspace_switched";
                        };
                    };
                };
                /** @description Slack is off on this server: it has no `CONNECTION_SECRETS_KEY` to seal Slack’s secrets with. */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "slack_not_configured";
                        };
                    };
                };
            };
        };
        put?: never;
        post?: never;
        /**
         * Disconnect a factory’s Slack app
         * @description Revokes the bot token, as far as Slack answers, and forgets everything Consola kept for the app: its credentials, its events, its links not used yet and its requests’ threads. The app itself stays in Slack, until someone deletes it there (`appSettingsUrl`). Only an owner or admin may.
         */
        delete: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    factoryId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Disconnected. */
                204: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content?: never;
                };
                /** @description No `x-consola-workspace` header: the request does not say which workspace its page shows. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "invalid_request";
                        };
                    };
                };
                /** @description No session: the person is signed out. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "signed_out";
                        };
                    };
                };
                /** @description Only an owner or admin of the workspace may (`not_allowed`). Or: The person is not a member of the workspace their session has active, or no longer (`not_a_member`), or the change did not come from the web app (`bad_origin`). */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_allowed";
                        } | {
                            /** @enum {string} */
                            error: "not_a_member";
                        } | {
                            /** @enum {string} */
                            error: "bad_origin";
                        };
                    };
                };
                /** @description The workspace has no such factory (`factory_not_found`), or it has no Slack app (`slack_not_set_up`). */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "factory_not_found";
                        } | {
                            /** @enum {string} */
                            error: "slack_not_set_up";
                        };
                    };
                };
                /** @description The session has no workspace active (`no_active_workspace`), or another than the page shows (`workspace_switched`): another tab switched it. Loading the page again is the fix. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "no_active_workspace";
                        } | {
                            /** @enum {string} */
                            error: "workspace_switched";
                        };
                    };
                };
                /** @description Slack is off on this server: it has no `CONNECTION_SECRETS_KEY` to seal Slack’s secrets with. */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "slack_not_configured";
                        };
                    };
                };
            };
        };
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/factories/{factoryId}/slack/credentials": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        /**
         * Save a factory’s Slack app credentials
         * @description The app’s client ID, client secret and signing secret. The secrets are sealed before they are stored, and never answered. Saved with the client ID the app already has, an install stays; with another, it is forgotten. Only an owner or admin may.
         */
        put: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    factoryId: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["SlackCredentials"];
                };
            };
            responses: {
                /** @description Saved: the factory’s Slack app now. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["SlackAppStatus"];
                    };
                };
                /** @description A credential is missing or not of the shape Slack gives it (`invalid_credentials`, each named). Or (`invalid_request`): No `x-consola-workspace` header: the request does not say which workspace its page shows. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["InvalidSlackCredentials"] | {
                            /** @enum {string} */
                            error: "invalid_request";
                        };
                    };
                };
                /** @description No session: the person is signed out. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "signed_out";
                        };
                    };
                };
                /** @description Only an owner or admin of the workspace may (`not_allowed`). Or: The person is not a member of the workspace their session has active, or no longer (`not_a_member`), or the change did not come from the web app (`bad_origin`). */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_allowed";
                        } | {
                            /** @enum {string} */
                            error: "not_a_member";
                        } | {
                            /** @enum {string} */
                            error: "bad_origin";
                        };
                    };
                };
                /** @description The workspace has no factory with that id that the caller sees: none, or one of a team a member is not in. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "factory_not_found";
                        };
                    };
                };
                /** @description The session has no workspace active (`no_active_workspace`), or another than the page shows (`workspace_switched`): another tab switched it. Loading the page again is the fix. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "no_active_workspace";
                        } | {
                            /** @enum {string} */
                            error: "workspace_switched";
                        };
                    };
                };
                /** @description The body is not JSON (`Content-Type: application/json`). */
                415: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "unsupported_media_type";
                        };
                    };
                };
                /** @description Slack is off on this server: it has no `CONNECTION_SECRETS_KEY` to seal Slack’s secrets with. */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "slack_not_configured";
                        };
                    };
                };
            };
        };
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/factories/{factoryId}/slack/install": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Start adding a factory’s Slack app to Slack
         * @description Slack’s authorise page for the factory’s app, carrying a state signed for this person and factory, for ten minutes. Only an owner or admin may. No cache keeps the answer (`Cache-Control: no-store`).
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    factoryId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Where to send the person. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["SlackInstallAddress"];
                    };
                };
                /** @description No `x-consola-workspace` header: the request does not say which workspace its page shows. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "invalid_request";
                        };
                    };
                };
                /** @description No session: the person is signed out. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "signed_out";
                        };
                    };
                };
                /** @description Only an owner or admin of the workspace may (`not_allowed`). Or: The person is not a member of the workspace their session has active, or no longer (`not_a_member`), or the change did not come from the web app (`bad_origin`). */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_allowed";
                        } | {
                            /** @enum {string} */
                            error: "not_a_member";
                        } | {
                            /** @enum {string} */
                            error: "bad_origin";
                        };
                    };
                };
                /** @description The workspace has no factory with that id that the caller sees: none, or one of a team a member is not in. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "factory_not_found";
                        };
                    };
                };
                /** @description The factory’s app has no credentials yet (`credentials_missing`). Or: The session has no workspace active (`no_active_workspace`), or another than the page shows (`workspace_switched`): another tab switched it. Loading the page again is the fix. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "credentials_missing";
                        } | {
                            /** @enum {string} */
                            error: "no_active_workspace";
                        } | {
                            /** @enum {string} */
                            error: "workspace_switched";
                        };
                    };
                };
                /** @description Slack is off on this server: it has no `CONNECTION_SECRETS_KEY` to seal Slack’s secrets with. */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "slack_not_configured";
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
    "/api/slack/oauth/callback": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * Where Slack sends a person back after “Add to Slack”
         * @description Every factory’s Slack app’s redirect URL, reached by a browser redirect from Slack with `code` and `state`, or `error`. It needs no session: the signed state names the workspace, the factory and the person, so it works on the tunnel’s address too. It never answers JSON: it always redirects to the factory’s settings in the web app, with how it ended in `?slack=`: one of `installed`, `cancelled`, `bad_state`, `expired`, `not_allowed`, `factory_not_found`, `credentials_missing`, `credentials_changed`, `code_refused`, `not_a_bot`, `enterprise_install`, `app_taken`, `wrong_app`, `invalid`, `unavailable`, `not_configured`.
         */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description To `<PUBLIC_URL>/?slack=<result>#/factories/<factoryId>/settings`, or, when the state names no factory, `<PUBLIC_URL>/?slack=<result>#/settings/connections`. */
                302: {
                    headers: {
                        location: string;
                        [name: string]: unknown;
                    };
                    content?: never;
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
    "/api/slack/link-requests/{token}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * A one-time link, as its page shows it
         * @description What the link page shows before the person confirms: whether it still works, the Slack account it links, and whether it is for the session’s active workspace.
         */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    /** @description The token of a one-time link Consola sent in Slack. */
                    token: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The link. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["SlackLinkRequest"];
                    };
                };
                /** @description No `x-consola-workspace` header: the request does not say which workspace its page shows. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "invalid_request";
                        };
                    };
                };
                /** @description No session: the person is signed out. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "signed_out";
                        };
                    };
                };
                /** @description The person is not a member of the workspace their session has active, or no longer. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_a_member";
                        };
                    };
                };
                /** @description No link has that token. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "link_not_found";
                        };
                    };
                };
                /** @description The session has no workspace active (`no_active_workspace`), or another than the page shows (`workspace_switched`): another tab switched it. Loading the page again is the fix. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "no_active_workspace";
                        } | {
                            /** @enum {string} */
                            error: "workspace_switched";
                        };
                    };
                };
                /** @description Slack is off on this server: it has no `CONNECTION_SECRETS_KEY` to seal Slack’s secrets with. */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "slack_not_configured";
                        };
                    };
                };
            };
        };
        put?: never;
        /**
         * Confirm a one-time link
         * @description Links the Slack account the link names to the person, in the session’s active workspace, which must be the link’s. The link works once. The bot then says so in Slack, as far as Slack answers.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    /** @description The token of a one-time link Consola sent in Slack. */
                    token: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Linked, or linked already to this person. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["SlackLink"];
                    };
                };
                /** @description No `x-consola-workspace` header: the request does not say which workspace its page shows. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "invalid_request";
                        };
                    };
                };
                /** @description No session: the person is signed out. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "signed_out";
                        };
                    };
                };
                /** @description The person is not a member of the workspace their session has active, or no longer (`not_a_member`), or the change did not come from the web app (`bad_origin`). */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_a_member";
                        } | {
                            /** @enum {string} */
                            error: "bad_origin";
                        };
                    };
                };
                /** @description No link has that token. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "link_not_found";
                        };
                    };
                };
                /** @description The link was used already (`link_used`) or has expired (`link_expired`), is for another workspace than the session’s active one (`other_workspace`), or its Slack account is linked to someone else there (`linked_to_someone_else`). Or: The session has no workspace active (`no_active_workspace`), or another than the page shows (`workspace_switched`): another tab switched it. Loading the page again is the fix. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "link_used";
                        } | {
                            /** @enum {string} */
                            error: "link_expired";
                        } | {
                            /** @enum {string} */
                            error: "other_workspace";
                        } | {
                            /** @enum {string} */
                            error: "linked_to_someone_else";
                        } | {
                            /** @enum {string} */
                            error: "no_active_workspace";
                        } | {
                            /** @enum {string} */
                            error: "workspace_switched";
                        };
                    };
                };
                /** @description Slack is off on this server: it has no `CONNECTION_SECRETS_KEY` to seal Slack’s secrets with. */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "slack_not_configured";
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
    "/api/slack/links": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** My Slack accounts linked in my active workspace */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The person’s links, oldest first. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["SlackLinks"];
                    };
                };
                /** @description No `x-consola-workspace` header: the request does not say which workspace its page shows. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "invalid_request";
                        };
                    };
                };
                /** @description No session: the person is signed out. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "signed_out";
                        };
                    };
                };
                /** @description The person is not a member of the workspace their session has active, or no longer. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_a_member";
                        };
                    };
                };
                /** @description The session has no workspace active (`no_active_workspace`), or another than the page shows (`workspace_switched`): another tab switched it. Loading the page again is the fix. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "no_active_workspace";
                        } | {
                            /** @enum {string} */
                            error: "workspace_switched";
                        };
                    };
                };
                /** @description Slack is off on this server: it has no `CONNECTION_SECRETS_KEY` to seal Slack’s secrets with. */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "slack_not_configured";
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
    "/api/slack/links/{linkId}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post?: never;
        /**
         * Unlink one of my Slack accounts
         * @description A person removes only their own links, in the session’s active workspace.
         */
        delete: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    linkId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Unlinked. */
                204: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content?: never;
                };
                /** @description No `x-consola-workspace` header: the request does not say which workspace its page shows. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "invalid_request";
                        };
                    };
                };
                /** @description No session: the person is signed out. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "signed_out";
                        };
                    };
                };
                /** @description The person is not a member of the workspace their session has active, or no longer (`not_a_member`), or the change did not come from the web app (`bad_origin`). */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_a_member";
                        } | {
                            /** @enum {string} */
                            error: "bad_origin";
                        };
                    };
                };
                /** @description The person has no link with that id in the active workspace. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "link_not_found";
                        };
                    };
                };
                /** @description The session has no workspace active (`no_active_workspace`), or another than the page shows (`workspace_switched`): another tab switched it. Loading the page again is the fix. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "no_active_workspace";
                        } | {
                            /** @enum {string} */
                            error: "workspace_switched";
                        };
                    };
                };
                /** @description Slack is off on this server: it has no `CONNECTION_SECRETS_KEY` to seal Slack’s secrets with. */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "slack_not_configured";
                        };
                    };
                };
            };
        };
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/slack/events/{factoryId}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Receive one of Slack’s events for a factory’s app
         * @description A factory’s Events API request URL. Slack calls it, with no session and no Origin, so it is outside the origin check. The body is Slack’s JSON, read as raw bytes and checked against `X-Slack-Signature` (`v0=` and the HMAC-SHA256 of `v0:<X-Slack-Request-Timestamp>:<body>` under the factory’s signing secret, compared in constant time), with a timestamp within five minutes, before anything else is read. Before the factory has a signing secret, only Slack’s check of the URL (`url_verification`) is answered, unchecked, and it changes nothing. An event (`event_callback`) must name the factory’s app and Slack workspace, is recorded once by its `event_id`, and is answered at once; a mention of the bot or a direct message to it then starts a request for the factory’s orchestrator.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    factoryId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Slack’s check of the URL, answered; or an event, received. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["SlackChallenge"] | components["schemas"]["SlackEventReceived"];
                    };
                };
                /** @description Signed, but the body is not what Slack sends. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "invalid_event";
                        };
                    };
                };
                /** @description No signature, a timestamp more than five minutes away, or not Slack’s signature over this body under the factory’s signing secret. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "bad_signature";
                        };
                    };
                };
                /** @description Signed, but the event names another Slack app or Slack workspace than the factory’s. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "wrong_app";
                        };
                    };
                };
                /** @description No factory has that id. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "factory_not_found";
                        };
                    };
                };
                /** @description The factory’s app has no signing secret in Consola yet, so only Slack’s check of the URL is answered (`slack_not_set_up`); or it is not added to a Slack workspace yet, so no event is taken (`slack_not_installed`). */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "slack_not_set_up";
                        } | {
                            /** @enum {string} */
                            error: "slack_not_installed";
                        };
                    };
                };
                /** @description Over the 1048576 bytes Consola reads. */
                413: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "too_large";
                        };
                    };
                };
                /** @description Slack is off on this server: it has no `CONNECTION_SECRETS_KEY` (`slack_not_configured`). Or the database did not answer, or the factory’s secret does not open with this server’s key (`unavailable`): Slack sends the event again. */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "slack_not_configured";
                        } | {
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
    "/api/mcp-connections": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * The workspace’s MCP connections
         * @description Every member sees what is connected: the workspace’s connections, and the connections of the factories they see, with only the grants to factories they see. No answer holds a key.
         */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The connections. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["McpConnections"];
                    };
                };
                /** @description No `x-consola-workspace` header: the request does not say which workspace its page shows. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "invalid_request";
                        };
                    };
                };
                /** @description No session: the person is signed out. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "signed_out";
                        };
                    };
                };
                /** @description The person is not a member of the workspace their session has active, or no longer. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_a_member";
                        };
                    };
                };
                /** @description The session has no workspace active (`no_active_workspace`), or another than the page shows (`workspace_switched`): another tab switched it. Loading the page again is the fix. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "no_active_workspace";
                        } | {
                            /** @enum {string} */
                            error: "workspace_switched";
                        };
                    };
                };
            };
        };
        put?: never;
        /**
         * Connect an MCP server
         * @description Seals the key, saves the connection and its grants and, when a relay is configured, has it read the server’s tools. A server the relay cannot read is kept, its health saying why; with no relay, or one that does not answer, it stays `unchecked`. With `client_credentials`, the relay first asks the server afresh for its token address: one on another host than `tokenHost` is refused, nothing is sent there and nothing is saved. Only an owner or admin may.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["McpConnectionDraft"];
                };
            };
            responses: {
                /** @description The connection, added. */
                201: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["McpConnection"];
                    };
                };
                /** @description A field is not acceptable (`invalid_connection`, each named). Or (`invalid_request`): No `x-consola-workspace` header: the request does not say which workspace its page shows. Or the body is not what the route takes. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["InvalidMcpConnection"] | {
                            /** @enum {string} */
                            error: "invalid_request";
                        };
                    };
                };
                /** @description No session: the person is signed out. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "signed_out";
                        };
                    };
                };
                /** @description Only an owner or admin of the workspace may (`not_allowed`). Or: The person is not a member of the workspace their session has active, or no longer (`not_a_member`), or the change did not come from the web app (`bad_origin`). */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_allowed";
                        } | {
                            /** @enum {string} */
                            error: "not_a_member";
                        } | {
                            /** @enum {string} */
                            error: "bad_origin";
                        };
                    };
                };
                /** @description The workspace has no factory with that id that the caller sees: none, or one of a team a member is not in. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "factory_not_found";
                        };
                    };
                };
                /** @description The workspace, or the owning factory, has a connection of the name (`name_taken`). Or, for `client_credentials`, the server takes no client ID and secret (`no_client_credentials`, with why), or its token address is on another host than the one shown (`token_host_moved`): ask again and show the person. Or it is another site’s than the server’s and that was not accepted (`other_site`, with both hosts): ask the person, and send it again with `acceptsOtherSite`. Nothing was saved. Or: The session has no workspace active (`no_active_workspace`), or another than the page shows (`workspace_switched`): another tab switched it. Loading the page again is the fix. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "name_taken";
                        } | {
                            /** @enum {string} */
                            error: "token_host_moved";
                        } | {
                            /** @enum {string} */
                            error: "other_site";
                            /** @description The server’s host, which gets the token. */
                            serverHost: string;
                            /** @description The host the client secret goes to. */
                            tokenHost: string;
                        } | {
                            /** @enum {string} */
                            error: "no_client_credentials";
                            /** @enum {string} */
                            reason: "not_offered" | "no_sign_in" | "resource_mismatch" | "issuer_mismatch" | "unsupported" | "unsafe_address" | "unreachable";
                        } | {
                            /** @enum {string} */
                            error: "no_active_workspace";
                        } | {
                            /** @enum {string} */
                            error: "workspace_switched";
                        };
                    };
                };
                /** @description The body is not JSON (`Content-Type: application/json`). */
                415: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "unsupported_media_type";
                        };
                    };
                };
                /** @description The person tried 10 credentials in the last ten minutes: adding a service account’s, and changing what a connection acts with, counted together. Nothing was asked or changed. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "too_many_tries";
                        };
                    };
                };
                /** @description No relay is configured (`relay_not_configured`), the relay did not answer (`relay_unavailable`), or there is no `CONNECTION_SECRETS_KEY` (`connections_not_configured`). The first two only for `client_credentials`, whose token address the relay asks for. Nothing was saved. */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "relay_not_configured";
                        } | {
                            /** @enum {string} */
                            error: "relay_unavailable";
                        } | {
                            /** @enum {string} */
                            error: "connections_not_configured";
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
    "/api/mcp-connections/{connectionId}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post?: never;
        /**
         * Remove an MCP connection
         * @description Forgets the connection, its key and its grants. Only an owner or admin may.
         */
        delete: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    connectionId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Removed. */
                204: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content?: never;
                };
                /** @description No `x-consola-workspace` header: the request does not say which workspace its page shows. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "invalid_request";
                        };
                    };
                };
                /** @description No session: the person is signed out. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "signed_out";
                        };
                    };
                };
                /** @description Only an owner or admin of the workspace may (`not_allowed`). Or: The person is not a member of the workspace their session has active, or no longer (`not_a_member`), or the change did not come from the web app (`bad_origin`). */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_allowed";
                        } | {
                            /** @enum {string} */
                            error: "not_a_member";
                        } | {
                            /** @enum {string} */
                            error: "bad_origin";
                        };
                    };
                };
                /** @description The workspace has no connection with that id, whether or not another workspace does. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "connection_not_found";
                        };
                    };
                };
                /** @description The session has no workspace active (`no_active_workspace`), or another than the page shows (`workspace_switched`): another tab switched it. Loading the page again is the fix. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "no_active_workspace";
                        } | {
                            /** @enum {string} */
                            error: "workspace_switched";
                        };
                    };
                };
            };
        };
        options?: never;
        head?: never;
        /**
         * Change an MCP connection
         * @description Changes the name shown, the address, the header, the scheme or the key. An edit that names the address, header, scheme or a new key is checked again. Another address for a connection with a key needs the key again, or is refused (a problem on `apiKey`) before anything is saved or asked. Only an owner or admin may.
         */
        patch: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    connectionId: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["McpConnectionChange"];
                };
            };
            responses: {
                /** @description The connection, changed. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["McpConnection"];
                    };
                };
                /** @description A field is not acceptable (`invalid_connection`, each named). Or (`invalid_request`): No `x-consola-workspace` header: the request does not say which workspace its page shows. Or the body is not what the route takes. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["InvalidMcpConnection"] | {
                            /** @enum {string} */
                            error: "invalid_request";
                        };
                    };
                };
                /** @description No session: the person is signed out. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "signed_out";
                        };
                    };
                };
                /** @description Only an owner or admin of the workspace may (`not_allowed`). Or: The person is not a member of the workspace their session has active, or no longer (`not_a_member`), or the change did not come from the web app (`bad_origin`). */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_allowed";
                        } | {
                            /** @enum {string} */
                            error: "not_a_member";
                        } | {
                            /** @enum {string} */
                            error: "bad_origin";
                        };
                    };
                };
                /** @description The workspace has no connection with that id, whether or not another workspace does. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "connection_not_found";
                        };
                    };
                };
                /** @description Nothing was changed: read it again. Its address is not `shownUrl`, so it was not the one shown (`address_changed`), or someone changed its credentials or its address since it was shown, or as this was saved (`connection_changed`). Or: The session has no workspace active (`no_active_workspace`), or another than the page shows (`workspace_switched`): another tab switched it. Loading the page again is the fix. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "address_changed";
                        } | {
                            /** @enum {string} */
                            error: "connection_changed";
                        } | {
                            /** @enum {string} */
                            error: "no_active_workspace";
                        } | {
                            /** @enum {string} */
                            error: "workspace_switched";
                        };
                    };
                };
                /** @description The body is not JSON (`Content-Type: application/json`). */
                415: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "unsupported_media_type";
                        };
                    };
                };
                /** @description MCP connections are off on this server: it has no `CONNECTION_SECRETS_KEY` to seal an API key with. */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "connections_not_configured";
                        };
                    };
                };
            };
        };
        trace?: never;
    };
    "/api/mcp-connections/{connectionId}/credentials": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        /**
         * Change who an MCP connection acts as: a key, or a service account
         * @description Replaces what the connection acts with, whichever it held, on the same connection: its id, name, owner, grants and plugin stay. The new credentials are checked with the server first, and a failed check changes nothing and says why; `saveAnyway` saves them all the same. What they replace is forgotten at once, and a person’s sign-in revoked as far as the service answers; a service account’s token runs out by itself. Runs under way go on with the new credentials, within a minute. To act as a person instead, start a sign-in (`POST /api/mcp-connections/{connectionId}/sign-in`): the old credentials work until it finishes and the server takes it. Only an owner or admin may.
         */
        put: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    connectionId: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["McpCredentials"];
                };
            };
            responses: {
                /** @description The connection, with its new credentials and the tools they list. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["McpConnection"];
                    };
                };
                /** @description A field is not acceptable (`invalid_connection`, each named). Or (`invalid_request`): No `x-consola-workspace` header: the request does not say which workspace its page shows. Or the body is not what the route takes. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["InvalidMcpConnection"] | {
                            /** @enum {string} */
                            error: "invalid_request";
                        };
                    };
                };
                /** @description No session: the person is signed out. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "signed_out";
                        };
                    };
                };
                /** @description Only an owner or admin of the workspace may (`not_allowed`). Or: The person is not a member of the workspace their session has active, or no longer (`not_a_member`), or the change did not come from the web app (`bad_origin`). */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_allowed";
                        } | {
                            /** @enum {string} */
                            error: "not_a_member";
                        } | {
                            /** @enum {string} */
                            error: "bad_origin";
                        };
                    };
                };
                /** @description The workspace has no connection with that id, whether or not another workspace does. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "connection_not_found";
                        };
                    };
                };
                /** @description Nothing was changed. The check failed (`check_failed`, with why). Or the connection’s address is not the one shown (`address_changed`), or someone changed its credentials since it was shown, or while these were checked (`connection_changed`): read it again. Or the server takes no client ID and secret (`no_client_credentials`, with why), or its token address is on another host than the one shown (`token_host_moved`): ask again and show the person. Or it is another site’s than the server’s and that was not accepted (`other_site`, with both hosts): ask the person, and send it again with `acceptsOtherSite`. Or: The session has no workspace active (`no_active_workspace`), or another than the page shows (`workspace_switched`): another tab switched it. Loading the page again is the fix. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "check_failed";
                            /** @enum {string} */
                            reason: "unreachable" | "unauthorized" | "refused" | "not_mcp" | "too_large" | "credentials_refused" | "token_unreachable";
                        } | {
                            /** @enum {string} */
                            error: "address_changed";
                        } | {
                            /** @enum {string} */
                            error: "connection_changed";
                        } | {
                            /** @enum {string} */
                            error: "token_host_moved";
                        } | {
                            /** @enum {string} */
                            error: "other_site";
                            /** @description The server’s host, which gets the token. */
                            serverHost: string;
                            /** @description The host the client secret goes to. */
                            tokenHost: string;
                        } | {
                            /** @enum {string} */
                            error: "no_client_credentials";
                            /** @enum {string} */
                            reason: "not_offered" | "no_sign_in" | "resource_mismatch" | "issuer_mismatch" | "unsupported" | "unsafe_address" | "unreachable";
                        } | {
                            /** @enum {string} */
                            error: "no_active_workspace";
                        } | {
                            /** @enum {string} */
                            error: "workspace_switched";
                        };
                    };
                };
                /** @description The body is not JSON (`Content-Type: application/json`). */
                415: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "unsupported_media_type";
                        };
                    };
                };
                /** @description The person tried 10 credentials in the last ten minutes: adding a service account’s, and changing what a connection acts with, counted together. Nothing was asked or changed. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "too_many_tries";
                        };
                    };
                };
                /** @description No relay is configured (`relay_not_configured`), the relay did not answer (`relay_unavailable`), or there is no `CONNECTION_SECRETS_KEY` (`connections_not_configured`). Nothing changed. A key is saved with no relay only by `saveAnyway`. */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "relay_not_configured";
                        } | {
                            /** @enum {string} */
                            error: "relay_unavailable";
                        } | {
                            /** @enum {string} */
                            error: "connections_not_configured";
                        };
                    };
                };
            };
        };
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/mcp-connections/{connectionId}/grants": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        /**
         * Set which factories may use an MCP connection
         * @description Replaces the grants as a whole. Only an owner or admin may.
         */
        put: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    connectionId: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["McpGrantsChange"];
                };
            };
            responses: {
                /** @description The connection, with its grants now. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["McpConnection"];
                    };
                };
                /** @description The body is not what the route takes. Or: No `x-consola-workspace` header: the request does not say which workspace its page shows. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "invalid_request";
                        };
                    };
                };
                /** @description No session: the person is signed out. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "signed_out";
                        };
                    };
                };
                /** @description Only an owner or admin of the workspace may (`not_allowed`). Or: The person is not a member of the workspace their session has active, or no longer (`not_a_member`), or the change did not come from the web app (`bad_origin`). */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_allowed";
                        } | {
                            /** @enum {string} */
                            error: "not_a_member";
                        } | {
                            /** @enum {string} */
                            error: "bad_origin";
                        };
                    };
                };
                /** @description The workspace has no such connection (`connection_not_found`), or a factory named is not one the caller sees (`factory_not_found`). */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "connection_not_found";
                        } | {
                            /** @enum {string} */
                            error: "factory_not_found";
                        };
                    };
                };
                /** @description The session has no workspace active (`no_active_workspace`), or another than the page shows (`workspace_switched`): another tab switched it. Loading the page again is the fix. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "no_active_workspace";
                        } | {
                            /** @enum {string} */
                            error: "workspace_switched";
                        };
                    };
                };
                /** @description The body is not JSON (`Content-Type: application/json`). */
                415: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "unsupported_media_type";
                        };
                    };
                };
            };
        };
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/mcp-connections/{connectionId}/check": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Check an MCP connection
         * @description Has the relay read the server’s tools again with the connection’s key, and saves what it read, or the health that says why it could not. Only an owner or admin may.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    connectionId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The connection, as the check left it. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["McpConnection"];
                    };
                };
                /** @description No `x-consola-workspace` header: the request does not say which workspace its page shows. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "invalid_request";
                        };
                    };
                };
                /** @description No session: the person is signed out. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "signed_out";
                        };
                    };
                };
                /** @description Only an owner or admin of the workspace may (`not_allowed`). Or: The person is not a member of the workspace their session has active, or no longer (`not_a_member`), or the change did not come from the web app (`bad_origin`). */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_allowed";
                        } | {
                            /** @enum {string} */
                            error: "not_a_member";
                        } | {
                            /** @enum {string} */
                            error: "bad_origin";
                        };
                    };
                };
                /** @description The workspace has no connection with that id, whether or not another workspace does. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "connection_not_found";
                        };
                    };
                };
                /** @description The address its token comes from did not answer, so the server was not asked and nothing changed (`check_failed`, with `token_unreachable`, the reason changing its credentials gives). Or: The session has no workspace active (`no_active_workspace`), or another than the page shows (`workspace_switched`): another tab switched it. Loading the page again is the fix. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "check_failed";
                            /** @enum {string} */
                            reason: "token_unreachable";
                        } | {
                            /** @enum {string} */
                            error: "no_active_workspace";
                        } | {
                            /** @enum {string} */
                            error: "workspace_switched";
                        };
                    };
                };
                /** @description No relay is configured (`relay_not_configured`), the relay did not answer and nothing changed (`relay_unavailable`), or there is no `CONNECTION_SECRETS_KEY` to open the key with (`connections_not_configured`). */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "relay_not_configured";
                        } | {
                            /** @enum {string} */
                            error: "relay_unavailable";
                        } | {
                            /** @enum {string} */
                            error: "connections_not_configured";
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
    "/api/factories/{factoryId}/mcp-connections": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * A factory’s MCP connections
         * @description The connections the factory may use (its own, and the workspace’s granted to it), and, for each agent of its latest files, the servers it names and what keeps it from them. Any member who sees the factory may read it.
         */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    factoryId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The factory’s connections and agents. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["FactoryMcpConnections"];
                    };
                };
                /** @description No `x-consola-workspace` header: the request does not say which workspace its page shows. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "invalid_request";
                        };
                    };
                };
                /** @description No session: the person is signed out. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "signed_out";
                        };
                    };
                };
                /** @description The person is not a member of the workspace their session has active, or no longer. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_a_member";
                        };
                    };
                };
                /** @description The workspace has no factory with that id that the caller sees: none, or one of a team a member is not in. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "factory_not_found";
                        };
                    };
                };
                /** @description The session has no workspace active (`no_active_workspace`), or another than the page shows (`workspace_switched`): another tab switched it. Loading the page again is the fix. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "no_active_workspace";
                        } | {
                            /** @enum {string} */
                            error: "workspace_switched";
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
    "/api/mcp-connections/sign-in-options": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * How an MCP server may be connected
         * @description Has the relay ask the server at `url` how it is signed in to (its 401, its protected resource metadata, its authorization server’s), and says, for a person’s sign-in, a service account’s client ID and secret, and an API key, whether Consola can connect it that way. Only an owner or admin may: it has the relay connect to an address they type.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["McpSignInOptionsAsk"];
                };
            };
            responses: {
                /** @description Each way, and why not where it cannot be. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["McpSignInOptions"];
                    };
                };
                /** @description The address is not one a connection could be saved with (`invalid_address`, in words). Or (`invalid_request`): No `x-consola-workspace` header: the request does not say which workspace its page shows. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "invalid_address";
                            message: string;
                        } | {
                            /** @enum {string} */
                            error: "invalid_request";
                        };
                    };
                };
                /** @description No session: the person is signed out. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "signed_out";
                        };
                    };
                };
                /** @description Only an owner or admin of the workspace may (`not_allowed`). Or: The person is not a member of the workspace their session has active, or no longer (`not_a_member`), or the change did not come from the web app (`bad_origin`). */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_allowed";
                        } | {
                            /** @enum {string} */
                            error: "not_a_member";
                        } | {
                            /** @enum {string} */
                            error: "bad_origin";
                        };
                    };
                };
                /** @description The session has no workspace active (`no_active_workspace`), or another than the page shows (`workspace_switched`): another tab switched it. Loading the page again is the fix. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "no_active_workspace";
                        } | {
                            /** @enum {string} */
                            error: "workspace_switched";
                        };
                    };
                };
                /** @description The body is not JSON (`Content-Type: application/json`). */
                415: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "unsupported_media_type";
                        };
                    };
                };
                /** @description No relay is configured (`relay_not_configured`), the relay did not answer (`relay_unavailable`), or there is no `CONNECTION_SECRETS_KEY` (`connections_not_configured`). Nothing was asked. */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "relay_not_configured";
                        } | {
                            /** @enum {string} */
                            error: "relay_unavailable";
                        } | {
                            /** @enum {string} */
                            error: "connections_not_configured";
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
    "/api/mcp-connections/{connectionId}/sign-in": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Sign in to an MCP connection
         * @description Begins a sign-in to a connection, as the person asking, whatever it acts as now: what it holds works until the sign-in finishes and the server lists its tools to it, which then replaces it, unless its credentials were changed meanwhile. Its client is chosen (Consola’s Client ID Metadata Document, a client registered by hand, or one the service registers now), PKCE’s verifier is kept sealed, and a state is signed for this session. Answers the service’s sign-in page, where the browser goes; the service sends it back to `/api/mcp-connections/oauth/callback`. The body is what the person was shown before they said yes (the connection’s address, the sign-in page’s host and the connection’s `credentialVersion`); any of them different now is refused, so nobody signs in somewhere they were not told of, or over a change they did not see. Signing in again (Reconnect) replaces its sign-in once the new one finishes, and a sign-in the person began to it before is replaced. Only an owner or admin may.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    connectionId: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["McpSignInAsk"];
                };
            };
            responses: {
                /** @description Where the browser goes to sign in. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["McpSignInStart"];
                    };
                };
                /** @description The body is not what the route takes. Or: No `x-consola-workspace` header: the request does not say which workspace its page shows. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "invalid_request";
                        };
                    };
                };
                /** @description No session: the person is signed out. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "signed_out";
                        };
                    };
                };
                /** @description Only an owner or admin of the workspace may (`not_allowed`). Or: The person is not a member of the workspace their session has active, or no longer (`not_a_member`), or the change did not come from the web app (`bad_origin`). */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_allowed";
                        } | {
                            /** @enum {string} */
                            error: "not_a_member";
                        } | {
                            /** @enum {string} */
                            error: "bad_origin";
                        };
                    };
                };
                /** @description The workspace has no connection with that id, whether or not another workspace does. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "connection_not_found";
                        };
                    };
                };
                /** @description The connection’s address is not the one shown (`address_changed`), someone changed its credentials since it was shown (`connection_changed`: read it again), or the server now signs people in at another host than the one shown (`sign_in_moved`): ask again and show the person. Or the server offers no sign-in Consola can use (`no_sign_in`, with why), or refused to register Consola (`registration_refused`, with `redirect` when it will not send people back to this deployment’s address). Or: The session has no workspace active (`no_active_workspace`), or another than the page shows (`workspace_switched`): another tab switched it. Loading the page again is the fix. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "address_changed";
                        } | {
                            /** @enum {string} */
                            error: "connection_changed";
                        } | {
                            /** @enum {string} */
                            error: "sign_in_moved";
                        } | {
                            /** @enum {string} */
                            error: "no_sign_in";
                            /** @enum {string} */
                            reason: "no_sign_in" | "resource_mismatch" | "issuer_mismatch" | "no_pkce" | "unsupported" | "unsafe_address" | "unreachable" | "no_client" | "needs_public_address";
                        } | {
                            /** @enum {string} */
                            error: "registration_refused";
                            /** @enum {string} */
                            reason: "redirect" | "other";
                        } | {
                            /** @enum {string} */
                            error: "no_active_workspace";
                        } | {
                            /** @enum {string} */
                            error: "workspace_switched";
                        };
                    };
                };
                /** @description The body is not JSON (`Content-Type: application/json`). */
                415: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "unsupported_media_type";
                        };
                    };
                };
                /** @description The person began 10 sign-ins in the last ten minutes. */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "too_many_sign_ins";
                        };
                    };
                };
                /** @description No relay is configured (`relay_not_configured`), the relay did not answer (`relay_unavailable`), or there is no `CONNECTION_SECRETS_KEY` (`connections_not_configured`). Nothing changed. */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "relay_not_configured";
                        } | {
                            /** @enum {string} */
                            error: "relay_unavailable";
                        } | {
                            /** @enum {string} */
                            error: "connections_not_configured";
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
    "/api/mcp-connections/oauth/callback": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * Where a service sends a person back after signing in
         * @description The redirect URI of every MCP sign-in, reached by a browser redirect from the service with `code`, `state` and `iss`, or `error`. It never answers JSON. It reads the session itself: the state must be the app’s, and the sign-in it names this person’s and session’s own and unused; `iss` must name the issuer the sign-in began with; the person must still be an owner or admin; the connection must still be at the same address, with the credentials it had when the sign-in began. Then the relay exchanges the code. A connection that acts with something already keeps it, and the new tokens are given up, unless the server lists its tools to them: `server_refused` where it refused them, `server_unchecked` where they could not be tried. Otherwise the tokens are sealed and kept. It redirects to the web app’s MCPs page, at the connection it was for once the sign-in was found to be this person’s and session’s own, with how it ended in `?mcp=`: one of `connected`, `denied`, `refused`, `bad_state`, `expired`, `signed_out`, `not_allowed`, `issuer_mismatch`, `connection_changed`, `server_refused`, `server_unchecked`, `unavailable`, `not_saved`, `not_configured`.
         */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description To `<PUBLIC_URL>/?mcp=<result>#/mcps`, or `#/mcps/<connectionId>`, and nowhere else. */
                302: {
                    headers: {
                        location: string;
                        [name: string]: unknown;
                    };
                    content?: never;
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
    "/api/mcp-connections/oauth/client-metadata.json": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * Consola’s OAuth Client ID Metadata Document
         * @description What a service reads to know Consola as a client when its address is the client id (draft-ietf-oauth-client-id-metadata-document): its name, its address and its one redirect URI, a public client. Served only where `PUBLIC_URL` is https at a public host, since a service fetches it.
         */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The document. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["McpClientMetadata"];
                    };
                };
                /** @description This deployment serves none: its `PUBLIC_URL` is not https at a public host. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_found";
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
    "/api/plugins": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * The workspace’s plugins
         * @description Where the workspace’s plugins come from, the plugins installed for it, and what they brought. Any member may read it. Nothing is asked of GitHub.
         */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The plugins and their sources. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["PluginsView"];
                    };
                };
                /** @description No `x-consola-workspace` header: the request does not say which workspace its page shows. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "invalid_request";
                        };
                    };
                };
                /** @description No session: the person is signed out. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "signed_out";
                        };
                    };
                };
                /** @description The person is not a member of the workspace their session has active, or no longer. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_a_member";
                        };
                    };
                };
                /** @description The session has no workspace active (`no_active_workspace`), or another than the page shows (`workspace_switched`): another tab switched it. Loading the page again is the fix. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "no_active_workspace";
                        } | {
                            /** @enum {string} */
                            error: "workspace_switched";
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
    "/api/plugins/available": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * Every plugin the workspace could install
         * @description Every plugin of the lists Consola keeps and of the workspace’s private sources, installed or not, with what is inside each one that is stored. Any member may read it; inside a private source’s plugins, only an owner or admin sees. Nothing is asked of GitHub.
         */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The plugins. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["AvailablePlugins"];
                    };
                };
                /** @description No `x-consola-workspace` header: the request does not say which workspace its page shows. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "invalid_request";
                        };
                    };
                };
                /** @description No session: the person is signed out. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "signed_out";
                        };
                    };
                };
                /** @description The person is not a member of the workspace their session has active, or no longer. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_a_member";
                        };
                    };
                };
                /** @description The session has no workspace active (`no_active_workspace`), or another than the page shows (`workspace_switched`): another tab switched it. Loading the page again is the fix. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "no_active_workspace";
                        } | {
                            /** @enum {string} */
                            error: "workspace_switched";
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
    "/api/plugin-links": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Find the plugins a GitHub link leads to
         * @description Looks up a GitHub link. A public repository, or a plugin’s folder in one, is kept as a source of kind `link`: pick its plugins from the answer; it goes after two hours with nothing installed. One of a list Consola keeps answers that list. A private repository the workspace’s GitHub connection covers becomes a source of kind `private`, whose plugins join the workspace’s list. Only an owner or admin may.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["NewPluginLink"];
                };
            };
            responses: {
                /** @description The source, with the plugins the link leads to. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["PluginSourceDetail"];
                    };
                };
                /** @description The link is not one Consola can read, or it leads to no plugin and no list of plugins (`invalid_source`, saying why). Or (`invalid_request`): No `x-consola-workspace` header: the request does not say which workspace its page shows. Or the body is not what the route takes. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["InvalidSource"] | {
                            /** @enum {string} */
                            error: "invalid_request";
                        };
                    };
                };
                /** @description No session: the person is signed out. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "signed_out";
                        };
                    };
                };
                /** @description Only an owner or admin of the workspace may (`not_allowed`). Or: The person is not a member of the workspace their session has active, or no longer (`not_a_member`), or the change did not come from the web app (`bad_origin`). */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_allowed";
                        } | {
                            /** @enum {string} */
                            error: "not_a_member";
                        } | {
                            /** @enum {string} */
                            error: "bad_origin";
                        };
                    };
                };
                /** @description The repository is not one the workspace can read: none has that name, or it is private and not one the workspace’s GitHub connection covers, with no word on which (`repository_not_found`). */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "repository_not_found";
                        };
                    };
                };
                /** @description The session has no workspace active (`no_active_workspace`), or another than the page shows (`workspace_switched`): another tab switched it. Loading the page again is the fix. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "no_active_workspace";
                        } | {
                            /** @enum {string} */
                            error: "workspace_switched";
                        };
                    };
                };
                /** @description The body is not JSON (`Content-Type: application/json`). */
                415: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "unsupported_media_type";
                        };
                    };
                };
                /** @description GitHub did not answer (`repository_unavailable`), or a limit on reading it was reached: GitHub’s, or the workspace’s part of it (`github_rate_limited`). What is stored stays as it was. */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "repository_unavailable";
                        } | components["schemas"]["GitHubLimited"];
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
    "/api/plugin-sources/{sourceId}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * A source of plugins
         * @description A source with the plugins it lists, as they are stored. Any member may read it. Nothing is asked of GitHub.
         */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    sourceId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The source. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["PluginSourceDetail"];
                    };
                };
                /** @description No `x-consola-workspace` header: the request does not say which workspace its page shows. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "invalid_request";
                        };
                    };
                };
                /** @description No session: the person is signed out. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "signed_out";
                        };
                    };
                };
                /** @description The person is not a member of the workspace their session has active, or no longer. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_a_member";
                        };
                    };
                };
                /** @description The workspace sees no source with that id (`source_not_found`). */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "source_not_found";
                        };
                    };
                };
                /** @description The session has no workspace active (`no_active_workspace`), or another than the page shows (`workspace_switched`): another tab switched it. Loading the page again is the fix. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "no_active_workspace";
                        } | {
                            /** @enum {string} */
                            error: "workspace_switched";
                        };
                    };
                };
            };
        };
        put?: never;
        post?: never;
        /**
         * Remove a private source
         * @description Forgets a private source and its files, once no plugin of it is installed. A list or a link is not removed (`source_not_found`). Only an owner or admin may.
         */
        delete: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    sourceId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Removed. */
                204: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content?: never;
                };
                /** @description No `x-consola-workspace` header: the request does not say which workspace its page shows. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "invalid_request";
                        };
                    };
                };
                /** @description No session: the person is signed out. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "signed_out";
                        };
                    };
                };
                /** @description Only an owner or admin of the workspace may (`not_allowed`). Or: The person is not a member of the workspace their session has active, or no longer (`not_a_member`), or the change did not come from the web app (`bad_origin`). */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_allowed";
                        } | {
                            /** @enum {string} */
                            error: "not_a_member";
                        } | {
                            /** @enum {string} */
                            error: "bad_origin";
                        };
                    };
                };
                /** @description The workspace has no private source with that id. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "source_not_found";
                        };
                    };
                };
                /** @description Plugins of it are installed (`source_in_use`, naming them). Or: The session has no workspace active (`no_active_workspace`), or another than the page shows (`workspace_switched`): another tab switched it. Loading the page again is the fix. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["SourceInUse"] | {
                            /** @enum {string} */
                            error: "no_active_workspace";
                        } | {
                            /** @enum {string} */
                            error: "workspace_switched";
                        };
                    };
                };
            };
        };
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/plugin-sources/{sourceId}/sync": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Sync a source of plugins now
         * @description Reads the source again, as its daily sync would, and so says which installed plugins have an update. No installed plugin changes. At most once in ten minutes. A long sync answers with `syncState` `syncing`, and goes on. Only an owner or admin may.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    sourceId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The source, as it stands now. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["PluginSourceView"];
                    };
                };
                /** @description The link is not one Consola can read, or it leads to no plugin and no list of plugins (`invalid_source`, saying why). Or (`invalid_request`): No `x-consola-workspace` header: the request does not say which workspace its page shows. Or the body is not what the route takes. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["InvalidSource"] | {
                            /** @enum {string} */
                            error: "invalid_request";
                        };
                    };
                };
                /** @description No session: the person is signed out. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "signed_out";
                        };
                    };
                };
                /** @description Only an owner or admin of the workspace may (`not_allowed`). Or: The person is not a member of the workspace their session has active, or no longer (`not_a_member`), or the change did not come from the web app (`bad_origin`). */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_allowed";
                        } | {
                            /** @enum {string} */
                            error: "not_a_member";
                        } | {
                            /** @enum {string} */
                            error: "bad_origin";
                        };
                    };
                };
                /** @description The workspace sees no source with that id (`source_not_found`), or the repository is not one the workspace can read: none has that name, or it is private and not one the workspace’s GitHub connection covers, with no word on which (`repository_not_found`). */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "source_not_found";
                        } | {
                            /** @enum {string} */
                            error: "repository_not_found";
                        };
                    };
                };
                /** @description The session has no workspace active (`no_active_workspace`), or another than the page shows (`workspace_switched`): another tab switched it. Loading the page again is the fix. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "no_active_workspace";
                        } | {
                            /** @enum {string} */
                            error: "workspace_switched";
                        };
                    };
                };
                /** @description GitHub did not answer (`repository_unavailable`), or a limit on reading it was reached: GitHub’s, or the workspace’s part of it (`github_rate_limited`). What is stored stays as it was. */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "repository_unavailable";
                        } | components["schemas"]["GitHubLimited"];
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
    "/api/plugin-sources/{sourceId}/plugins/{name}/read": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Read a plugin from GitHub, if it has to be
         * @description Reads the plugin, and the plugins it needs that the same source lists, unless what is stored is right still. It waits a few seconds, then says how the reading stands. A private source’s plugins are read by its sync alone: the answer says how that stands. Any member may; of a private source only an owner or admin.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    sourceId: string;
                    /** @description The plugin’s name, as the source’s list writes it. */
                    name: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description How the reading stands. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["PluginReading"];
                    };
                };
                /** @description No `x-consola-workspace` header: the request does not say which workspace its page shows. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "invalid_request";
                        };
                    };
                };
                /** @description No session: the person is signed out. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "signed_out";
                        };
                    };
                };
                /** @description The source is a private repository, whose plugins only an owner or admin may open (`not_allowed`). Or: The person is not a member of the workspace their session has active, or no longer (`not_a_member`), or the change did not come from the web app (`bad_origin`). */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_allowed";
                        } | {
                            /** @enum {string} */
                            error: "not_a_member";
                        } | {
                            /** @enum {string} */
                            error: "bad_origin";
                        };
                    };
                };
                /** @description The workspace sees no source with that id (`source_not_found`), or the source lists no plugin of that name (`plugin_not_found`). */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "source_not_found";
                        } | {
                            /** @enum {string} */
                            error: "plugin_not_found";
                        };
                    };
                };
                /** @description The session has no workspace active (`no_active_workspace`), or another than the page shows (`workspace_switched`): another tab switched it. Loading the page again is the fix. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "no_active_workspace";
                        } | {
                            /** @enum {string} */
                            error: "workspace_switched";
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
    "/api/plugin-sources/{sourceId}/plugins/{name}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * What a plugin would bring
         * @description The plugin and the plugins it needs, from their stored files, each at the commit an install would pin. Nothing is asked of GitHub. Any member may read it, but of a private source only an owner or admin.
         */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    sourceId: string;
                    /** @description The plugin’s name, as the source’s list writes it. */
                    name: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Everything an install would bring. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["PluginPreview"];
                    };
                };
                /** @description No `x-consola-workspace` header: the request does not say which workspace its page shows. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "invalid_request";
                        };
                    };
                };
                /** @description No session: the person is signed out. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "signed_out";
                        };
                    };
                };
                /** @description The source is a private repository, whose plugins only an owner or admin may open (`not_allowed`). Or: The person is not a member of the workspace their session has active, or no longer. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_allowed";
                        } | {
                            /** @enum {string} */
                            error: "not_a_member";
                        };
                    };
                };
                /** @description The workspace sees no source with that id (`source_not_found`), or the source lists no plugin of that name (`plugin_not_found`). */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "source_not_found";
                        } | {
                            /** @enum {string} */
                            error: "plugin_not_found";
                        };
                    };
                };
                /** @description Its files, or those of a plugin it needs, are not stored yet (`plugin_not_read`): ask for it to be read (`POST …/plugins/{name}/read`). Or: The session has no workspace active (`no_active_workspace`), or another than the page shows (`workspace_switched`): another tab switched it. Loading the page again is the fix. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "plugin_not_read";
                        } | {
                            /** @enum {string} */
                            error: "no_active_workspace";
                        } | {
                            /** @enum {string} */
                            error: "workspace_switched";
                        };
                    };
                };
                /** @description The plugin cannot be installed, as it was last read: its files are somewhere Consola does not read from or in a private repository of its own, it is too large, or it is no plugin. `problems` says which. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["InvalidPlugin"];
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
    "/api/plugin-sources/{sourceId}/plugins/{name}/install": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Install a plugin for the workspace
         * @description Installs the plugin and the plugins it needs, each with exactly the stored files of the commit the preview showed, and its list’s entry as it was approved. Nothing is asked of GitHub, and nothing of them changes until an owner or admin updates them. Only an owner or admin may.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    sourceId: string;
                    /** @description The plugin’s name, as the source’s list writes it. */
                    name: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["PluginApproval"];
                };
            };
            responses: {
                /** @description Installed. */
                201: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["PluginInstalled"];
                    };
                };
                /** @description The body is not what the route takes. Or: No `x-consola-workspace` header: the request does not say which workspace its page shows. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "invalid_request";
                        };
                    };
                };
                /** @description No session: the person is signed out. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "signed_out";
                        };
                    };
                };
                /** @description Only an owner or admin of the workspace may (`not_allowed`). Or: The person is not a member of the workspace their session has active, or no longer (`not_a_member`), or the change did not come from the web app (`bad_origin`). */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_allowed";
                        } | {
                            /** @enum {string} */
                            error: "not_a_member";
                        } | {
                            /** @enum {string} */
                            error: "bad_origin";
                        };
                    };
                };
                /** @description The workspace sees no source with that id (`source_not_found`), or the source lists no plugin of that name (`plugin_not_found`). */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "source_not_found";
                        } | {
                            /** @enum {string} */
                            error: "plugin_not_found";
                        };
                    };
                };
                /** @description What would be installed is not exactly what was approved: the source’s list moved since, or a plugin is missing, extra, at another commit or would give agents something else (`plugin_moved`). Nothing changed; a new preview shows it as it is now. Or it is installed from this source already (`already_installed`). Or: Its files, or those of a plugin it needs, are not stored yet (`plugin_not_read`): ask for it to be read (`POST …/plugins/{name}/read`). Or: The session has no workspace active (`no_active_workspace`), or another than the page shows (`workspace_switched`): another tab switched it. Loading the page again is the fix. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "plugin_moved";
                        } | {
                            /** @enum {string} */
                            error: "already_installed";
                        } | {
                            /** @enum {string} */
                            error: "plugin_not_read";
                        } | {
                            /** @enum {string} */
                            error: "no_active_workspace";
                        } | {
                            /** @enum {string} */
                            error: "workspace_switched";
                        };
                    };
                };
                /** @description The body is not JSON (`Content-Type: application/json`). */
                415: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "unsupported_media_type";
                        };
                    };
                };
                /** @description The plugin cannot be installed, as it was last read: its files are somewhere Consola does not read from or in a private repository of its own, it is too large, or it is no plugin. `problems` says which. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["InvalidPlugin"];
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
    "/api/plugins/{installId}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * An installed plugin
         * @description What it brought, with the texts of its skills, subagents and commands, from the files kept when it was installed. Any member may read it.
         */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    installId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The plugin. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["PluginDetail"];
                    };
                };
                /** @description No `x-consola-workspace` header: the request does not say which workspace its page shows. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "invalid_request";
                        };
                    };
                };
                /** @description No session: the person is signed out. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "signed_out";
                        };
                    };
                };
                /** @description The person is not a member of the workspace their session has active, or no longer. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_a_member";
                        };
                    };
                };
                /** @description The workspace has no installed plugin with that id. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "plugin_not_found";
                        };
                    };
                };
                /** @description The session has no workspace active (`no_active_workspace`), or another than the page shows (`workspace_switched`): another tab switched it. Loading the page again is the fix. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "no_active_workspace";
                        } | {
                            /** @enum {string} */
                            error: "workspace_switched";
                        };
                    };
                };
            };
        };
        put?: never;
        post?: never;
        /**
         * Remove an installed plugin
         * @description Forgets the plugin and its files. One that another installed plugin needs stays until that one is removed. Only an owner or admin may.
         */
        delete: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    installId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Removed. */
                204: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content?: never;
                };
                /** @description No `x-consola-workspace` header: the request does not say which workspace its page shows. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "invalid_request";
                        };
                    };
                };
                /** @description No session: the person is signed out. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "signed_out";
                        };
                    };
                };
                /** @description Only an owner or admin of the workspace may (`not_allowed`). Or: The person is not a member of the workspace their session has active, or no longer (`not_a_member`), or the change did not come from the web app (`bad_origin`). */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_allowed";
                        } | {
                            /** @enum {string} */
                            error: "not_a_member";
                        } | {
                            /** @enum {string} */
                            error: "bad_origin";
                        };
                    };
                };
                /** @description The workspace has no installed plugin with that id. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "plugin_not_found";
                        };
                    };
                };
                /** @description Installed plugins need it (`plugin_needed`, naming them). Or: The session has no workspace active (`no_active_workspace`), or another than the page shows (`workspace_switched`): another tab switched it. Loading the page again is the fix. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["PluginNeeded"] | {
                            /** @enum {string} */
                            error: "no_active_workspace";
                        } | {
                            /** @enum {string} */
                            error: "workspace_switched";
                        };
                    };
                };
            };
        };
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/plugins/{installId}/update": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * What updating an installed plugin would do
         * @description The plugin as an update would leave it, from its stored files: what that adds, removes and changes, and the plugins it newly needs. Nothing is asked of GitHub. Any member may read it, but of a private source only an owner or admin.
         */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    installId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description What the update would do. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["PluginUpdatePreview"];
                    };
                };
                /** @description No `x-consola-workspace` header: the request does not say which workspace its page shows. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "invalid_request";
                        };
                    };
                };
                /** @description No session: the person is signed out. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "signed_out";
                        };
                    };
                };
                /** @description The source is a private repository, whose plugins only an owner or admin may open (`not_allowed`). Or: The person is not a member of the workspace their session has active, or no longer. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_allowed";
                        } | {
                            /** @enum {string} */
                            error: "not_a_member";
                        };
                    };
                };
                /** @description The workspace has no installed plugin with that id. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "plugin_not_found";
                        };
                    };
                };
                /** @description Its source no longer lists it (`plugin_unlisted`). Or: Its files, or those of a plugin it needs, are not stored yet (`plugin_not_read`): ask for it to be read (`POST …/plugins/{name}/read`). Or: The session has no workspace active (`no_active_workspace`), or another than the page shows (`workspace_switched`): another tab switched it. Loading the page again is the fix. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "plugin_unlisted";
                        } | {
                            /** @enum {string} */
                            error: "plugin_not_read";
                        } | {
                            /** @enum {string} */
                            error: "no_active_workspace";
                        } | {
                            /** @enum {string} */
                            error: "workspace_switched";
                        };
                    };
                };
                /** @description The plugin cannot be installed, as it was last read: its files are somewhere Consola does not read from or in a private repository of its own, it is too large, or it is no plugin. `problems` says which. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["InvalidPlugin"];
                    };
                };
            };
        };
        put?: never;
        /**
         * Update an installed plugin
         * @description Moves the plugin to exactly the stored files of the commit the preview of the update showed, with its list’s entry then, and installs the plugins it newly needs, each at the commit shown. Nothing is asked of GitHub. Only an owner or admin may.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    installId: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["PluginApproval"];
                };
            };
            responses: {
                /** @description Updated. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["PluginUpdated"];
                    };
                };
                /** @description The body is not what the route takes. Or: No `x-consola-workspace` header: the request does not say which workspace its page shows. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "invalid_request";
                        };
                    };
                };
                /** @description No session: the person is signed out. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "signed_out";
                        };
                    };
                };
                /** @description Only an owner or admin of the workspace may (`not_allowed`). Or: The person is not a member of the workspace their session has active, or no longer (`not_a_member`), or the change did not come from the web app (`bad_origin`). */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_allowed";
                        } | {
                            /** @enum {string} */
                            error: "not_a_member";
                        } | {
                            /** @enum {string} */
                            error: "bad_origin";
                        };
                    };
                };
                /** @description The workspace has no installed plugin with that id. */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "plugin_not_found";
                        };
                    };
                };
                /** @description What would be installed is not exactly what was approved: the source’s list moved since, or a plugin is missing, extra, at another commit or would give agents something else (`plugin_moved`). Nothing changed; a new preview shows it as it is now. Or its source no longer lists it (`plugin_unlisted`). Or: Its files, or those of a plugin it needs, are not stored yet (`plugin_not_read`): ask for it to be read (`POST …/plugins/{name}/read`). Or: The session has no workspace active (`no_active_workspace`), or another than the page shows (`workspace_switched`): another tab switched it. Loading the page again is the fix. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "plugin_moved";
                        } | {
                            /** @enum {string} */
                            error: "plugin_unlisted";
                        } | {
                            /** @enum {string} */
                            error: "plugin_not_read";
                        } | {
                            /** @enum {string} */
                            error: "no_active_workspace";
                        } | {
                            /** @enum {string} */
                            error: "workspace_switched";
                        };
                    };
                };
                /** @description The body is not JSON (`Content-Type: application/json`). */
                415: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "unsupported_media_type";
                        };
                    };
                };
                /** @description The plugin cannot be installed, as it was last read: its files are somewhere Consola does not read from or in a private repository of its own, it is too large, or it is no plugin. `problems` says which. */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["InvalidPlugin"];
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
    "/api/model-keys": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * The workspace’s model keys
         * @description Whether each harness has a key, and when it was entered; never the key. Any member may read it.
         */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description One entry per harness. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ModelKeys"];
                    };
                };
                /** @description No `x-consola-workspace` header: the request does not say which workspace its page shows. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "invalid_request";
                        };
                    };
                };
                /** @description No session: the person is signed out. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "signed_out";
                        };
                    };
                };
                /** @description The person is not a member of the workspace their session has active, or no longer. */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_a_member";
                        };
                    };
                };
                /** @description The session has no workspace active (`no_active_workspace`), or another than the page shows (`workspace_switched`): another tab switched it. Loading the page again is the fix. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "no_active_workspace";
                        } | {
                            /** @enum {string} */
                            error: "workspace_switched";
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
    "/api/model-keys/{harness}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        /**
         * Set a harness’s model key
         * @description Seals the key for the workspace and the harness and keeps it, replacing any. Only an owner or admin may.
         */
        put: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    harness: "claude" | "codex";
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["SetModelKey"];
                };
            };
            responses: {
                /** @description The key is kept. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["ModelKey"];
                    };
                };
                /** @description The key is not acceptable (`invalid_key`). Or (`invalid_request`): No `x-consola-workspace` header: the request does not say which workspace its page shows. Or the harness is not one, or the body is not `{ key }`. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["InvalidModelKey"] | {
                            /** @enum {string} */
                            error: "invalid_request";
                        };
                    };
                };
                /** @description No session: the person is signed out. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "signed_out";
                        };
                    };
                };
                /** @description Only an owner or admin of the workspace may (`not_allowed`). Or: The person is not a member of the workspace their session has active, or no longer (`not_a_member`), or the change did not come from the web app (`bad_origin`). */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_allowed";
                        } | {
                            /** @enum {string} */
                            error: "not_a_member";
                        } | {
                            /** @enum {string} */
                            error: "bad_origin";
                        };
                    };
                };
                /** @description The session has no workspace active (`no_active_workspace`), or another than the page shows (`workspace_switched`): another tab switched it. Loading the page again is the fix. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "no_active_workspace";
                        } | {
                            /** @enum {string} */
                            error: "workspace_switched";
                        };
                    };
                };
                /** @description The body is not JSON (`Content-Type: application/json`). */
                415: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "unsupported_media_type";
                        };
                    };
                };
                /** @description Model keys are off on this server: it has no `CONNECTION_SECRETS_KEY` to seal a key with. */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "keys_not_configured";
                        };
                    };
                };
            };
        };
        post?: never;
        /**
         * Remove a harness’s model key
         * @description Forgets the key, if one is kept. Only an owner or admin may.
         */
        delete: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    harness: "claude" | "codex";
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Removed, or there was none. */
                204: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content?: never;
                };
                /** @description No `x-consola-workspace` header: the request does not say which workspace its page shows. Or the harness is not one. */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "invalid_request";
                        };
                    };
                };
                /** @description No session: the person is signed out. */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "signed_out";
                        };
                    };
                };
                /** @description Only an owner or admin of the workspace may (`not_allowed`). Or: The person is not a member of the workspace their session has active, or no longer (`not_a_member`), or the change did not come from the web app (`bad_origin`). */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_allowed";
                        } | {
                            /** @enum {string} */
                            error: "not_a_member";
                        } | {
                            /** @enum {string} */
                            error: "bad_origin";
                        };
                    };
                };
                /** @description The session has no workspace active (`no_active_workspace`), or another than the page shows (`workspace_switched`): another tab switched it. Loading the page again is the fix. */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "no_active_workspace";
                        } | {
                            /** @enum {string} */
                            error: "workspace_switched";
                        };
                    };
                };
                /** @description Model keys are off on this server: it has no `CONNECTION_SECRETS_KEY` to seal a key with. */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "keys_not_configured";
                        };
                    };
                };
            };
        };
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/gateway/sessions/{sessionId}/route": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * Where a running session's host is, for the session gateway
         * @description The gateway asks once per session and keeps the answer while the session runs. It says nothing of who may use the route: the gateway checks each request's pass for the session itself. The address is one the deployment calls (`SANDBOX_HOST_SUFFIXES`, `LOCAL_SANDBOXES`); a session whose address is not is `not_found`.
         */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    sessionId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The session runs, at that address. */
                200: {
                    headers: {
                        /** @description Never kept by a cache. */
                        "Cache-Control"?: "no-store";
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["GatewayRoute"];
                    };
                };
                /** @description No `Authorization: Bearer <GATEWAY_SECRET>`, another secret, or no gateway configured. */
                401: {
                    headers: {
                        /** @description Never kept by a cache. */
                        "Cache-Control"?: "no-store";
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "gateway_refused";
                        };
                    };
                };
                /** @description No running session has that id with an address the deployment calls: none, one still starting, or one ended. */
                404: {
                    headers: {
                        /** @description Never kept by a cache. */
                        "Cache-Control"?: "no-store";
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_found";
                        };
                    };
                };
                /** @description The database does not answer, or the session's headers cannot be opened (sealed under a key the app no longer has, until its runner reports them again). The gateway asks again later. */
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
    "/api/gateway/sessions/{sessionId}/app-documents/{attachmentId}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * An ended session's saved MCP app document, for the session gateway
         * @description What the session gateway serves an ended conversation's MCP app from (42.46, CON-214; 42.45, CON-213): the copy of the document the runner carried out of the sandbox with the session's record, never one fetched from the sandbox. The gateway asks for `personId`, the person a grant it checked names: the document is answered only while they still see the session and are still a member of its workspace, read live, as a socket's check reads it. The gateway checks the text against `sha256` before it serves it.
         */
        get: {
            parameters: {
                query: {
                    /** @description The person the gateway serves it to: the `sub` of the app's grant, which the gateway checked. */
                    personId: string;
                };
                header?: never;
                path: {
                    sessionId: string;
                    attachmentId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The document the record keeps under that id. */
                200: {
                    headers: {
                        /** @description Never kept by a cache. */
                        "Cache-Control"?: "no-store";
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["GatewayAppDocument"];
                    };
                };
                /** @description No `personId` to serve it to. */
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
                /** @description No `Authorization: Bearer <GATEWAY_SECRET>`, another secret, or no gateway configured. */
                401: {
                    headers: {
                        /** @description Never kept by a cache. */
                        "Cache-Control"?: "no-store";
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "gateway_refused";
                        };
                    };
                };
                /** @description The person no longer sees the session or is no longer a member of its workspace, or the session's record keeps no document under that id: no sealed record, or the document was left out of it. */
                404: {
                    headers: {
                        /** @description Never kept by a cache. */
                        "Cache-Control"?: "no-store";
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_found";
                        };
                    };
                };
                /** @description The database does not answer. The gateway asks again later. */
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
    "/api/gateway/sessions/{sessionId}/links/{port}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * Where a sandbox link's traffic goes, for one person, for the session gateway
         * @description What the session gateway forwards a sandbox link's traffic by (42.49, CON-217), for `personId`: the person a link's grant, or the gateway's own cookie for the link, names. Answered only while the person may open the link, read live: the session runs, the person is still a member of its workspace, and is its person or the link is shared with the workspace. The address is one the deployment calls (`SANDBOX_HOST_SUFFIXES`, `LOCAL_SANDBOXES`).
         */
        get: {
            parameters: {
                query: {
                    /** @description The person the gateway forwards for: the `sub` of the link's grant, or of its own cookie for the link. */
                    personId: string;
                };
                header?: never;
                path: {
                    sessionId: string;
                    /** @description The port, in decimal, from 1 to 65535. Any other text names no link (404). */
                    port: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The person may open the link, which reaches that address. */
                200: {
                    headers: {
                        /** @description Never kept by a cache. */
                        "Cache-Control"?: "no-store";
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["GatewaySandboxLink"];
                    };
                };
                /** @description No `personId` to forward for. */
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
                /** @description No `Authorization: Bearer <GATEWAY_SECRET>`, another secret, or no gateway configured. */
                401: {
                    headers: {
                        /** @description Never kept by a cache. */
                        "Cache-Control"?: "no-store";
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "gateway_refused";
                        };
                    };
                };
                /** @description The person may not open such a link now: no such session or link, the session ended, they are no longer a member of its workspace, or the link is its person's alone; or its address is not one the deployment calls. */
                404: {
                    headers: {
                        /** @description Never kept by a cache. */
                        "Cache-Control"?: "no-store";
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_found";
                        };
                    };
                };
                /** @description The database does not answer, or the link's headers cannot be opened (sealed under a key the app no longer has, until its runner reports them again). The gateway asks again later. */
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
    "/api/gateway/sockets/check": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Which of the sockets the session gateway holds may stay open
         * @description The gateway asks every few seconds, in one call, about every socket it holds, and closes those that may not stay. While this does not answer, it keeps them. Membership is read live, so a person removed from the workspace loses their sockets at the next check. The secret is checked before the body is read.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["GatewaySocketChecks"];
                };
            };
            responses: {
                /** @description Each socket, with whether it may stay. */
                200: {
                    headers: {
                        /** @description Never kept by a cache. */
                        "Cache-Control"?: "no-store";
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["GatewaySocketVerdicts"];
                    };
                };
                /** @description Not exactly `{ sockets }`, each exactly `{ sessionId, personId }`, or more than 500 of them. */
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
                /** @description No `Authorization: Bearer <GATEWAY_SECRET>`, another secret, or no gateway configured. */
                401: {
                    headers: {
                        /** @description Never kept by a cache. */
                        "Cache-Control"?: "no-store";
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "gateway_refused";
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
                /** @description The database does not answer. The gateway keeps its sockets. */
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
    "/api/relay/resolve": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * What a run token reaches on a server, for the relay
         * @description The relay asks for every MCP session it opens for a run, and again once its answer's `until` passes. The grant is read again at every ask: a grant removed or a connection deleted since answers `not_found`, and a grant lowered to read takes the write tools away. Nothing the run was not given as it started is ever added. The connection's health is not asked. The secret is checked before the body is read.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["RelayResolveRequest"];
                };
            };
            responses: {
                /** @description The run reaches the server. */
                200: {
                    headers: {
                        /** @description Never kept by a cache. */
                        "Cache-Control"?: "no-store";
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["RelayResolve"];
                    };
                };
                /** @description A body of another shape. */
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
                /** @description No `Authorization: Bearer <RELAY_SECRET>`, another secret, or no relay configured. */
                401: {
                    headers: {
                        /** @description Never kept by a cache. */
                        "Cache-Control"?: "no-store";
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "relay_refused";
                        };
                    };
                };
                /** @description A token the app did not make, a server the run was not given, a connection gone or no longer granted to the run's factory, or none of the run's tools left under the checked list and the grant as they are now. The relay drops what it kept for the token. */
                404: {
                    headers: {
                        /** @description Never kept by a cache. */
                        "Cache-Control"?: "no-store";
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "not_found";
                        };
                    };
                };
                /** @description The run's session ended, or its token is past its 12 hours: it reaches nothing more. The relay drops what it kept for every token of the run, which this names. */
                410: {
                    headers: {
                        /** @description Never kept by a cache. */
                        "Cache-Control"?: "no-store";
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["RelayEnded"];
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
                /** @description The connection's key does not open (sealed under a key the app no longer has, or with no `CONNECTION_SECRETS_KEY`), so the connection reads `needs_reconnect`; or the database does not answer. */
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
    "/api/relay/calls": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * The calls agents made through the relay
         * @description The relay reports every few seconds. A call whose run, or whose connection, the app does not hold is dropped, not refused. A live tool list that differs from the connection's checked one is noted, so its page says the server's tools changed. The secret is checked before the body is read.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["RelayCalls"];
                };
            };
            responses: {
                /** @description Recorded. */
                204: {
                    headers: {
                        /** @description Never kept by a cache. */
                        "Cache-Control"?: "no-store";
                        [name: string]: unknown;
                    };
                    content?: never;
                };
                /** @description Not exactly `{ calls }`, each exactly a call, or more than 500 of them. */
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
                /** @description No `Authorization: Bearer <RELAY_SECRET>`, another secret, or no relay configured. */
                401: {
                    headers: {
                        /** @description Never kept by a cache. */
                        "Cache-Control"?: "no-store";
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            error: "relay_refused";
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
                /** @description The database does not answer. The relay reports them again. */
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
    "/api/health": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * Whether the service can reach its database
         * @description Needs no session: it says nothing a person or a workspace holds.
         */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description It can. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {boolean} */
                            ok: true;
                        };
                    };
                };
                /** @description It cannot. */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {boolean} */
                            ok: false;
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
}
export type webhooks = Record<string, never>;
export interface components {
    schemas: {
        /**
         * @description How a Connect ended, as the callback names it in the web app’s `?github=`.
         * @enum {string}
         */
        GitHubCallbackResult: "choose" | "taken_elsewhere" | "connected" | "already_connected" | "requested" | "cancelled" | "bad_state" | "expired" | "not_allowed" | "code_refused" | "not_installer" | "not_account_admin" | "taken" | "invalid" | "unavailable" | "not_configured" | "signed_out";
        /**
         * @description How an “Add to Slack” ended, as the callback names it in the web app’s `?slack=`.
         * @enum {string}
         */
        SlackCallbackResult: "installed" | "cancelled" | "bad_state" | "expired" | "not_allowed" | "factory_not_found" | "credentials_missing" | "credentials_changed" | "code_refused" | "not_a_bot" | "enterprise_install" | "app_taken" | "wrong_app" | "invalid" | "unavailable" | "not_configured";
        /** @description How a person may sign in, or sign up: each way does both. */
        SignInMethods: {
            /** @description The ways to sign in here, in the order the page offers them: Google always, GitHub when its sign-in app is configured, and a code sent by email when email is. */
            methods: ("google" | "github" | "email")[];
        };
        /** @description Who is signed in, and their session’s active workspace. */
        Me: {
            user: components["schemas"]["Person"];
            workspace: components["schemas"]["MyWorkspace"] | null;
        };
        Person: {
            id: string;
            name: string;
            email: string;
            image: string | null;
        };
        /** @description A workspace as one of its members sees it. */
        MyWorkspace: {
            id: string;
            name: string;
            slug: string;
            /** @enum {string} */
            region: "eu" | "us";
            /** @enum {string} */
            role: "owner" | "admin" | "member";
            /** @description The icon the workspace wears, by the desktop app’s ids; null for none, which shows its initial. */
            icon: ("layout" | "briefcase" | "home" | "code" | "terminal" | "rocket" | "flask" | "lightbulb" | "palette" | "book" | "graduation-cap" | "globe" | "heart" | "star" | "zap" | "coffee" | "music" | "gamepad" | "camera" | "compass" | "mountain" | "leaf" | "sun" | "moon" | "emoji-rocket" | "emoji-sparkles" | "emoji-lightning" | "emoji-fire" | "emoji-target" | "emoji-brain" | "emoji-bulb" | "emoji-tools" | "emoji-laptop" | "emoji-robot" | "emoji-flask" | "emoji-palette" | "emoji-books" | "emoji-note" | "emoji-briefcase" | "emoji-house" | "emoji-coffee" | "emoji-seedling" | "emoji-tree" | "emoji-mountain" | "emoji-ocean" | "emoji-sun" | "emoji-moon" | "emoji-globe" | "emoji-star" | "emoji-heart" | "emoji-music" | "emoji-gamepad" | "emoji-cat" | "emoji-dog" | "emoji-fox" | "emoji-unicorn") | null;
            /** @description Whether the person may change how the workspace looks (an owner or admin). */
            canManage: boolean;
        };
        ActiveWorkspace: {
            workspaceId: string;
        };
        /** @description An icon from the desktop app’s set, or null to take the icon off. */
        WorkspaceIconChange: {
            icon: string | null;
        };
        /** @description A person’s own settings, kept on their account: the same in every workspace and every browser they sign in on. */
        Preferences: {
            /**
             * @description How Consola’s pages look to the person: `system` follows their computer, `light` and `dark` hold whatever it asks for. The desktop app’s ids.
             * @enum {string}
             */
            theme: "system" | "light" | "dark";
        };
        /** @description One of the themes (`system`, `light` or `dark`). */
        ThemeChange: {
            theme: string;
        };
        /** @description The members, with their roles and what the person may do with each, and whether and as which roles they may invite. */
        MembersList: {
            members: components["schemas"]["ListedMember"][];
            canInvite: boolean;
            inviteRoles: ("owner" | "admin" | "member")[];
        };
        /** @description A member, with what the person asking may do with them: the roles they may set them to, whether they may remove them, and whether it is their own row to leave. */
        ListedMember: {
            id: string;
            name: string;
            email: string;
            image: string | null;
            /** @enum {string} */
            role: "owner" | "admin" | "member";
            actions: {
                roles: ("owner" | "admin" | "member")[];
                remove: boolean;
                leave: boolean;
            };
        };
        /** @description The role the member is to have. */
        MemberRoleChange: {
            /** @enum {string} */
            role: "owner" | "admin" | "member";
        };
        /** @description The workspace the person’s session opens now, or null when they are in none. */
        LeftWorkspace: {
            workspace: components["schemas"]["MyWorkspace"] | null;
        };
        InvitationsList: {
            invitations: components["schemas"]["ListedInvitation"][];
        };
        /** @description A pending invite, as an owner or admin sees it. */
        ListedInvitation: {
            id: string;
            /** @description The address invited, trimmed and lowercase. */
            email: string;
            /** @enum {string} */
            role: "owner" | "admin" | "member";
            /**
             * @description Where the invite stands: `expired` past its expiry, `sender_cannot_grant` once its sender is out of the workspace or no longer holds a role that may invite as `role` (a resend makes the presser its sender).
             * @enum {string}
             */
            state: "pending" | "accepted" | "declined" | "revoked" | "expired" | "sender_cannot_grant";
            /** @description Who sent it last: who made it, or who last resent it or made a new link. */
            senderName: string | null;
            /** @description When it expires, as an ISO time. */
            expiresAt: string;
            /**
             * @description How the email with its current link went: `sent`, `failed`, or `off` when no email carries it (no email is configured, a resend went without one, or a new link was made).
             * @enum {string}
             */
            emailStatus: "sent" | "failed" | "off";
            /** @description Whether the person may resend it, make a new link for it, or revoke it: an owner any, an admin any but an owner’s. */
            canManage: boolean;
        };
        /** @description An invite made or sent again, with its link. */
        InviteSent: {
            invitation: components["schemas"]["ListedInvitation"];
            /** @description The link that opens the invite, holding its token: the only place the token is. A new one stops the earlier link working. */
            link: string;
            /**
             * @description How its email went: `sent`, `failed` (the invite stands; hand the link on), or `off` when no email is configured.
             * @enum {string}
             */
            email: "sent" | "failed" | "off";
        };
        /** @description The address has a pending invite already (expired or not): it is this one. */
        AlreadyInvited: {
            /** @enum {string} */
            error: "already_invited";
            invitation: components["schemas"]["ListedInvitation"];
        };
        /** @description An address (at most 254 characters once trimmed), the role to join as (at most the inviter’s own; an admin never invites an owner), and the teams of the workspace to join, each held once however often it is named. */
        InviteRequest: {
            email: string;
            /** @enum {string} */
            role: "owner" | "admin" | "member";
            /** @default [] */
            teamIds: string[];
        };
        /** @description An invite with a new link, which no email carried. */
        InviteLinked: {
            invitation: components["schemas"]["ListedInvitation"];
            /** @description The link that opens the invite, holding its token: the only place the token is. A new one stops the earlier link working. */
            link: string;
        };
        /** @description What an invite link is, to whoever holds it. */
        InvitationPreview: {
            /**
             * @description Where the invite stands: only a `pending` one can be accepted. `sender_cannot_grant` once its sender is out of the workspace or no longer holds a role that may invite as `role`, until someone resends it.
             * @enum {string}
             */
            state: "pending" | "accepted" | "declined" | "revoked" | "expired" | "sender_cannot_grant";
            workspace: components["schemas"]["InvitedWorkspace"];
            senderName: string | null;
            /** @enum {string} */
            role: "owner" | "admin" | "member";
            /** @description The address invited, masked: its first character, then `…@` and its domain. */
            invitedEmail: string;
            /** @description Whether the invite is for the person signed in (their address, verified, whatever its case); null with nobody signed in. */
            forYou: boolean | null;
        };
        /** @description The workspace an invite is to, as the person invited sees it before joining. */
        InvitedWorkspace: {
            name: string;
            icon: ("layout" | "briefcase" | "home" | "code" | "terminal" | "rocket" | "flask" | "lightbulb" | "palette" | "book" | "graduation-cap" | "globe" | "heart" | "star" | "zap" | "coffee" | "music" | "gamepad" | "camera" | "compass" | "mountain" | "leaf" | "sun" | "moon" | "emoji-rocket" | "emoji-sparkles" | "emoji-lightning" | "emoji-fire" | "emoji-target" | "emoji-brain" | "emoji-bulb" | "emoji-tools" | "emoji-laptop" | "emoji-robot" | "emoji-flask" | "emoji-palette" | "emoji-books" | "emoji-note" | "emoji-briefcase" | "emoji-house" | "emoji-coffee" | "emoji-seedling" | "emoji-tree" | "emoji-mountain" | "emoji-ocean" | "emoji-sun" | "emoji-moon" | "emoji-globe" | "emoji-star" | "emoji-heart" | "emoji-music" | "emoji-gamepad" | "emoji-cat" | "emoji-dog" | "emoji-fox" | "emoji-unicorn") | null;
        };
        /** @description The workspace the person joined, now their session’s active one. */
        InvitationAccepted: {
            workspace: components["schemas"]["MyWorkspace"];
        };
        /** @description The invite is for another address than the person’s, or their address is not verified. */
        InvitationForAnotherEmail: {
            /** @enum {string} */
            error: "invitation_for_another_email";
            /** @description The address invited, masked. */
            invitedEmail: string;
        };
        /** @description The invite can no longer be answered, and this is where it stands. */
        InvitationClosed: {
            /** @enum {string} */
            error: "invitation_closed";
            /** @enum {string} */
            state: "accepted" | "declined" | "revoked" | "expired" | "sender_cannot_grant";
        };
        MyInvitationsList: {
            invitations: components["schemas"]["MyInvitation"][];
        };
        /** @description An invite the person may accept now. */
        MyInvitation: {
            id: string;
            workspace: components["schemas"]["InvitedWorkspace"];
            senderName: string | null;
            /** @enum {string} */
            role: "owner" | "admin" | "member";
            /** @description When it expires, as an ISO time. */
            expiresAt: string;
        };
        /** @description Every problem, in the order the rules name them. */
        InvalidWorkspace: {
            /** @enum {string} */
            error: "invalid_workspace";
            problems: ("name_missing" | "name_too_long" | "slug_invalid")[];
        };
        /** @description A name (trimmed, at most 64 characters) and a slug of lowercase letters and digits with single dashes between (at most 48). The workspace is made in the deployment’s region, which no request names. */
        NewWorkspace: {
            name: string;
            slug: string;
        };
        /** @description The teams the caller sees: every team for owners and admins, the ones they are in for a member. */
        TeamList: {
            teams: components["schemas"]["Team"][];
            /** @description Whether the caller may make, rename and delete teams, and choose their members. */
            canManage: boolean;
        };
        Team: {
            id: string;
            name: string;
            /** @description Whether it is the workspace's first team, which every new member joins and which is never deleted. */
            first: boolean;
            /** @description Its members’ ids, in the order they joined it: only people who are members of the workspace now. */
            memberIds: string[];
            /** @description The pending invites that put the person they invite in it, by id, in the order they were made: for owners and admins; empty for a member. */
            invitationIds: string[];
        };
        /** @description Every problem with the name, at once. */
        InvalidTeam: {
            /** @enum {string} */
            error: "invalid_team";
            problems: ("name_missing" | "name_too_long" | "name_invalid")[];
        };
        /** @description A name (trimmed, 1 to 64 characters, no control characters), unique in the workspace whatever its case. */
        TeamName: {
            name: string;
        };
        /** @description The factories the caller sees, by name: every factory for owners and admins, the factories of the teams they are in for a member. */
        FactoryList: {
            factories: components["schemas"]["Factory"][];
        };
        Factory: {
            id: string;
            name: string;
            /** @description The team that owns it. */
            teamId: string;
            source: components["schemas"]["FactorySource"];
            /** @description Its latest version's number: 1 until its files are first saved, and one more with each save. */
            latestVersion: number;
            /** @description When its latest version was saved, as an ISO 8601 time. */
            updatedAt: string;
            /** @description When the caller starred it, as an ISO 8601 time, or null when they have not: stars are each person’s own. */
            starredAt: string | null;
        };
        /** @description Where the factory's files come from: `stored`, saved in Consola. A GitHub repository comes later. */
        FactorySource: {
            /** @enum {string} */
            kind: "stored";
        };
        /** @description Every problem with the name, at once. */
        InvalidFactory: {
            /** @enum {string} */
            error: "invalid_factory";
            problems: ("name_missing" | "name_too_long" | "name_invalid")[];
        };
        /** @description A name (trimmed, 1 to 64 characters, no control characters), unique in the workspace whatever its case, and the id of the team that owns it. */
        NewFactory: {
            name: string;
            teamId: string;
        };
        /** @description A factory, and its latest version with its files. */
        FactoryWithFiles: {
            factory: components["schemas"]["Factory"];
            version: components["schemas"]["FactoryVersion"];
        };
        /** @description One version of a factory's files, as saved. */
        FactoryVersion: {
            factoryId: string;
            version: number;
            /** @description When it was saved, as an ISO 8601 time. */
            savedAt: string;
            /** @description The id of the person who saved it. */
            savedBy: string;
            /** @description Its files, by path. */
            files: components["schemas"]["FactoryFile"][];
        };
        FactoryFile: {
            /** @description Its path inside the factory's folder, an agent team's: `factory.yml`, `agents/<name>/agent.md`, `automations/<name>/automation.md`, `skills/<name>/…`. */
            path: string;
            /** @description Its text. */
            content: string;
        };
        /** @description What changes, at least one of the two: both at once is one change, made whole or not at all. Its files and where they come from are not changed here. */
        FactoryChange: {
            /** @description Its new name (trimmed, 1 to 64 characters, no control characters), unique in the workspace whatever its case. */
            name?: string;
            /** @description The id of the team that owns it from now on. */
            teamId?: string;
        };
        /** @description The version saved. */
        SavedFactoryVersion: {
            version: components["schemas"]["FactoryVersion"];
        };
        /** @description Files that are not an agent team factory-spec reads with no problem: every problem, each naming its file. Nothing is saved. */
        InvalidFiles: {
            /** @enum {string} */
            error: "invalid_files";
            issues: components["schemas"]["FactoryIssue"][];
        };
        /** @description A problem with the files, as factory-spec's agent team check (`checkAgentTeamFiles`) words it. */
        FactoryIssue: {
            message: string;
            /** @description The file the problem is in; absent for a problem with the set as a whole. */
            file?: string;
            /** @description Where in the file, as a dotted path into its document (`repos[1]` in `factory.yml`); empty for the whole file or where the file's place has no path. */
            path: string;
            /** @description The line, from 1, when known. */
            line?: number;
            /** @description The automation the problem belongs to, when it has a name. */
            automation?: string;
            /** @description The file (or skill's folder) whose own problems this one only shows through, where it names one: the problem is counted there. */
            cause?: string;
        };
        /** @description The latest version is no longer `baseVersion`: someone saved since. Nothing is saved. */
        VersionMoved: {
            /** @enum {string} */
            error: "version_moved";
            latestVersion: number;
        };
        NewFactoryVersion: {
            /** @description The version the files were edited from, which must still be the latest: a save never undoes one it did not see. */
            baseVersion: number;
            /** @description Every file of the new version (at most 500, 8 MB in all): a file left out is not in it. */
            files: {
                path: string;
                content: string;
            }[];
        };
        /** @description Ready-made factory files a person can start from, such as an agent team. */
        FactoryTemplate: {
            /** @description The template’s id, such as `code-review-team`. */
            id: string;
            name: string;
            description: string;
            /** @description Its files, by path inside a factory's folder, to merge into a factory through the ordinary save. */
            files: components["schemas"]["FactoryFile"][];
        };
        /** @description The runs the caller sees, newest first: every run for owners and admins, the runs of their teams’ factories for a member, and a private run for its person alone. */
        RunList: {
            runs: components["schemas"]["RunSummary"][];
            /** @description The next page's `cursor`; null on the last page. */
            nextCursor: string | null;
            counts: components["schemas"]["PhaseCounts"];
            /** @description What the filters offer, whatever the query's filters: the factories and teams the caller sees, by name. */
            facets: {
                factories: {
                    id: string;
                    name: string;
                    teamId: string;
                    latestVersion: number;
                }[];
                teams: {
                    id: string;
                    name: string;
                }[];
            };
        };
        RunSummary: {
            /** @description Its id, which is its session’s. */
            id: string;
            /** @description Its item's title, else its request's first line; for a request from the web app, the first line of the person's message. At most 120 characters, on one line. */
            title: string;
            status: components["schemas"]["RunStatus"];
            phase: components["schemas"]["Phase"];
            /** @description Its factory, and the version of it the run started from. */
            factory: {
                id: string;
                name: string;
                version: number;
            };
            /** @description The team that owns the run's factory now. */
            teamId: string;
            trigger: components["schemas"]["RunTrigger"];
            /** @description What the trigger was: the event (`pull_request`), how a request from Slack came (`slack_mention`, `slack_dm` or `slack_reply`), or `web`, a request a person made in Consola, which only they see. */
            triggerDetail: string | null;
            /** @description The id of the person who started it, who may no longer be a member; null for a run no person started. */
            startedBy: string | null;
            item: components["schemas"]["RunItem"] | null;
            /** @description Which runner ran it: `cloud` for now. */
            runner: string;
            /** @description One sentence once it ends. */
            summary: string | null;
            error: string | null;
            /** @description The CLI's estimate, in dollars. Null while none was reported. */
            costUsd: number | null;
            /** @description When it was made, as an ISO 8601 time. */
            createdAt: string;
            /** @description When it started working, as an ISO 8601 time. */
            startedAt: string | null;
            /** @description When it ended, as an ISO 8601 time. */
            finishedAt: string | null;
            /** @description When it last changed, as an ISO 8601 time. */
            updatedAt: string;
        };
        /**
         * @description A run's status: `queued` while its session starts, `running`, `waiting` for a person's answer, `completed`, `failed`, or `cancelled` (its session stopped before its agent said it was done).
         * @enum {string}
         */
        RunStatus: "queued" | "running" | "waiting" | "completed" | "failed" | "cancelled";
        /**
         * @description Consola's grouping of a run's status, which the list filters and counts by: `active` (queued, running), `needs-you` (waiting for a person's answer), `completed`, `failed` and `stopped` (cancelled).
         * @enum {string}
         */
        Phase: "active" | "needs-you" | "completed" | "failed" | "stopped";
        /**
         * @description How a run was started: on an event (a pull request’s, a Slack message), or by a person’s act in Consola (`manual`).
         * @enum {string}
         */
        RunTrigger: "event" | "manual";
        /** @description The pull request a run is about, or the Slack message a request came from. */
        RunItem: {
            /** @description Its page, an https address: for a Slack message, its permalink. */
            url: string;
            /** @description Written by its author: text, never markup. For a Slack message, its first line. */
            title: string;
            /**
             * @description `pr`, or `slack`: the Slack message a request came from, with no `repo` or `number`.
             * @enum {string|null}
             */
            kind: "pr" | "slack" | null;
            /** @description `owner/name`, when known. */
            repo: string | null;
            number: number | null;
        };
        /** @description How many runs are in each phase. */
        PhaseCounts: {
            active: number;
            "needs-you": number;
            completed: number;
            failed: number;
            stopped: number;
        };
        RunDetail: {
            run: components["schemas"]["RunSummary"];
            /** @description The agent of the factory’s team that takes the first turn, by name: by default the orchestrator. */
            agent: string;
            /** @description The request the run was handed. */
            request: {
                /** @description What that agent was sent: Consola’s prompt, with the event or the person’s message. Untrusted (it may quote a pull request or a pasted ticket): show it as plain text only. */
                text: string;
            };
            /** @description The cloud session holding its conversation. */
            conversation: {
                sessionId: string;
            };
            /** @description The agents of the factory's team: the one that takes the first turn and those it may dispatch, among others. Empty when the version the run started from holds no team. */
            agents: components["schemas"]["RunAgent"][];
        };
        /** @description An agent of the team that takes a run, as its file says at the factory version the run started from. */
        RunAgent: {
            /** @description Its name in the factory. */
            name: string;
            /** @description The file that defines it, in the factory. */
            file: string;
            /** @description The model its file asks for, as written: never what it ran on. Null when its file names none, so it runs on its harness’s default. */
            model: string | null;
        };
        /** @description Where a new session in the workspace can start, and with what: the repositories the workspace's GitHub installations cover, and the harnesses a runner of the shared pool runs. */
        CloudSessionOptions: {
            /** @description Each as `owner/name`. */
            repositories: string[];
            /** @description Those a runner online runs that the workspace has a model key for. */
            harnesses: ("claude" | "codex")[];
        };
        /** @description A cloud session: a sandbox a runner of Consola's pool runs for a person, or an agent run an automation started, which nobody types into. */
        CloudSession: {
            id: string;
            workspaceId: string;
            /** @description The id of the person who started it, the only one who sees it (a session with a factory, started from the web app, included); null for an agent run no person owns (an automation's, a request from Slack's), which every member of the workspace sees. */
            personId: string | null;
            /** @description The repository it works in, as `owner/name`. Null for an agent run of a factory that names none (a request from Slack), which starts in an empty folder with no git credentials. A person’s session, and an agent run on a pull request, always have one. */
            repository: string | null;
            /**
             * @description The agent CLI the session runs.
             * @enum {string}
             */
            harness: "claude" | "codex";
            /**
             * @description `starting` goes to `running` or `failed`, and `running` to `stopped` or `failed`; `stopped` and `failed` are ends.
             * @enum {string}
             */
            status: "starting" | "running" | "stopped" | "failed";
            /** @description What the runner named it; for an agent run, Consola's own title (`<automation> · <owner/name>#<number> <title>`), which the runner never replaces. */
            title: string | null;
            /** @description The origin the session's host listens on, once the runner reported it. */
            hostUrl: string | null;
            /** @description The message the runner reported for a failure (its provider’s or its start script’s), shown as it came. A failed session has this or `errorCode`, never both. */
            error: string | null;
            /**
             * @description A failure Consola decided itself, which the web app words and never shows as a code: `runner_restarted` (the runner restarted, and the sandbox is gone), `runner_unreachable` (Consola could not hand the start on, or no runner ever held it) or `runner_failed` (the runner reported a failure with no message of its own); for an agent run that never started, also `runner_unavailable` (no runner online), `repository_not_offered`, `harness_not_offered`, `agent_run_invalid` (a start Consola could not compose from the factory’s files) and `connections_unresolved` (an agent’s MCP server does not resolve); and the shared pool’s `runner_lost` (the runner holding the session went away, and no other took it over), `start_waited_too_long` (no runner took the start in time), `no_model_key` (the workspace had no model key for the harness), `github_unavailable` (GitHub did not answer when the start needed it) and `claim_unreadable` (the runner could not read the session’s start from the API, a fault in Consola), which an agent run that never started can carry too.
             * @enum {string|null}
             */
            errorCode: "runner_restarted" | "runner_unreachable" | "runner_failed" | "runner_unavailable" | "repository_not_offered" | "harness_not_offered" | "agent_run_invalid" | "connections_unresolved" | "runner_lost" | "start_waited_too_long" | "no_model_key" | "github_unavailable" | "claim_unreadable" | null;
            /** @description Null: the runner that claims the session's lease runs it, and none is named here. A session of an older deployment may name the runner its start went to. */
            runnerId: string | null;
            /** @description When it was started, in epoch seconds. */
            createdAt: number;
            /** @description When it ended, in epoch seconds; null while it lives. */
            endedAt: number | null;
            /** @description What started an agent run: an automation (`CloudSessionOrigin`), a request from Slack (`SlackSessionOrigin`), or a person's session with a factory from the web app (`WebSessionOrigin`); null for a person's session on a repository. */
            origin: components["schemas"]["CloudSessionOrigin"] | components["schemas"]["SlackSessionOrigin"] | components["schemas"]["WebSessionOrigin"] | null;
            /** @description The runner's last report of an agent run; null until it sent one. */
            agentRun: components["schemas"]["AgentRunReport"] | null;
            /**
             * @description Why a `starting` session’s start still waits in the shared pool’s line: `workspace_cap`, the workspace runs as many sessions at once as the pool allows it, and this one starts when one of them ends; `runner_room`, no runner has had room for it yet. Null for any other session.
             * @enum {string|null}
             */
            waiting: "workspace_cap" | "runner_room" | null;
        };
        /** @description What started an agent run: an automation of a factory's agent team, on an item. */
        CloudSessionOrigin: {
            /** @enum {string} */
            kind: "automation";
            factoryId: string;
            factoryName: string;
            /** @description The automation that fired, by name. */
            automation: string;
            /** @description The agent that takes the first turn: the automation's, by default the orchestrator. */
            agent: string;
            /** @description The GitHub pull request the event was about. */
            item: {
                /** @enum {string} */
                kind: "pull_request";
                /** @description As `owner/name`. */
                repository: string;
                number: number;
                url: string;
                title: string;
                /** @description The commit the run checks out. */
                headSha: string;
            };
        };
        /** @description What started a request from Slack: a person mentioned a factory's bot, or sent it a direct message, and its orchestrator takes it. */
        SlackSessionOrigin: {
            /** @enum {string} */
            kind: "slack";
            factoryId: string;
            factoryName: string;
            /** @description The agent that takes the first turn: the orchestrator. */
            agent: string;
            /**
             * @description `mention`: the bot was mentioned in a channel; `dm`: sent a direct message; `reply`: a plain reply in a channel’s thread where the bot answered before.
             * @enum {string}
             */
            via: "mention" | "dm" | "reply";
            /** @description The Slack message the request came from. */
            message: {
                /** @description The Slack workspace (`T…`). */
                teamId: string;
                /** @description The channel, or the direct message. */
                channelId: string;
                /** @description The thread Consola answers in. */
                threadTs: string;
                /** @description The message itself. */
                messageTs: string;
                /** @description The message's permalink, from Slack. */
                permalink: string;
                /** @description The message's first line, cut: written by a person, shown as text. */
                title: string;
            };
        };
        /** @description What started a person's session with a factory, from the web app, with their first message: its orchestrator takes it. The session and its run are the person's alone. */
        WebSessionOrigin: {
            /** @enum {string} */
            kind: "web";
            factoryId: string;
            factoryName: string;
            /** @description The agent that takes the first turn: the orchestrator. */
            agent: string;
            /** @description The first line of the person's first message, cut: written by the person, shown as text. */
            title: string;
        };
        /** @description The runner's last report of an agent run, as it sent it. */
        AgentRunReport: {
            /** @enum {string} */
            state: "working" | "waiting" | "done" | "failed";
            /** @description The first agent's last message, as the runner reported it. */
            summary?: string;
            /** @description The agents the first agent dispatched. */
            agents?: {
                /** @description The dispatched agent's conversation. */
                id: string;
                /** @description Its name in the factory. */
                agent: string;
                /** @enum {string} */
                status: "working" | "done" | "failed";
                summary?: string;
            }[];
        };
        /** @description Exactly these two fields: a body naming anything else, a workspace above all, is refused. */
        NewCloudSession: {
            /** @description One the options list, as `owner/name`, in any case: one the workspace's GitHub installations cover. Its name may not start with a dot. */
            repository: string;
            /**
             * @description The agent CLI the session runs.
             * @enum {string}
             */
            harness: "claude" | "codex";
        };
        /** @description An ended session's record, as its runner copied it out of the sandbox: none, being copied, sealed, or unreadable. */
        CloudSessionRecord: {
            /** @enum {string} */
            state: "none";
        } | {
            /** @enum {string} */
            state: "copying";
        } | {
            /** @enum {string} */
            state: "sealed";
            /**
             * @description `runner`: its runner sealed it. `consola`: Consola sealed it itself, for a copy it refused (`refusal`) or one no runner will seal (its runner restarted, or gave the copy up), with what it held.
             * @enum {string}
             */
            sealedBy: "runner" | "consola";
            /** @description Why Consola refused the copy and sealed it, such as the size cap; null when it refused nothing. */
            refusal: string | null;
            /** @description The record, as its sealer wrote it: `@consola/runner-protocol`'s frame (`format`, `version`, `threadId`, `startedAt`, `events`, `appDocuments`, `endedAt`, `cutOff`), whose `events` only a reader of a conversation's items opens (`@consola/conversation`'s envelope). Its `cutOff` says whether it is whole. Consola never opens it. */
            record: {
                [key: string]: unknown;
            };
            droppedAppDocuments: components["schemas"]["DroppedAppDocument"][];
        } | {
            /** @enum {string} */
            state: "unreadable";
            /** @description Why: names the field, never what it held. */
            reason: string;
        };
        /** @description An MCP app document the record leaves out, as its reader would: its tool shows as a plain row. */
        DroppedAppDocument: {
            /** @description Its place among the documents the record's batches named, from 0. */
            index: number;
            /** @description Why: names the field, never what it held. */
            reason: string;
        };
        CloudSessionPass: {
            /** @description The session pass, a compact JWS signed with Consola's own pass key, which the session's host checks. */
            pass: string;
            /** @description The origin the session's host listens on. */
            hostUrl: string;
            /**
             * @description Where `hostUrl` leads: `gateway`, the session gateway's address for this session, which the gateway checks the pass against; `host`, the session host's own address, as its runner reported it, when the deployment has no gateway. A page told `gateway` refuses an address that does not name this session before it sends a pass.
             * @enum {string}
             */
            via: "gateway" | "host";
            /** @description When the pass expires, in epoch seconds: its `exp`. */
            expiresAt: number;
        };
        CloudSessionAppDocumentAddress: {
            /** @description Where the page's frame loads the document: the session gateway's app origin for this session (never the page's, never a session's gateway address), the attachment id, and a grant for the caller and this one document. The document is served there with the policy its tool declared. */
            url: string;
            /** @description When the grant expires, in epoch seconds: its `exp`, a minute on. A frame that opens again asks for another. */
            expiresAt: number;
        };
        SandboxLinks: {
            links: components["schemas"]["SandboxLink"][];
        };
        SandboxLink: {
            /** @description The port the link reaches in the sandbox. */
            port: number;
            /** @description The link's origin at the session gateway (`SANDBOX_LINKS_URL`), never the sandbox's address. Opening it with no visit of the person's own yet sends them to the web app, which asks for the link's address first. */
            url: string;
            scope: components["schemas"]["SandboxLinkScope"];
            /** @description When the link ends at the latest, in epoch seconds: its sandbox's own end (its runner's cap). It ends sooner, with its session, if the session ends first. */
            endsBy: number;
            /**
             * @description `open` while the session runs; `ended` with the session, for good.
             * @enum {string}
             */
            state: "open" | "ended";
            /** @description Whether the caller may change who opens it: the session's person alone, while it is open. */
            canShare: boolean;
        };
        /**
         * @description Who may open a sandbox link: the session's person (`person`, as every link starts), or anyone in its workspace (`workspace`), once that person chose to share it.
         * @enum {string}
         */
        SandboxLinkScope: "person" | "workspace";
        SandboxLinkScopeChange: {
            scope: components["schemas"]["SandboxLinkScope"];
        };
        SandboxLinkAddress: {
            /** @description Where the caller opens the link: its origin at the session gateway with a grant for the caller and this one link. The gateway trades the grant for a cookie of its own on the link's origin and sends the browser on without it. */
            url: string;
            /** @description When the grant expires, in epoch seconds: its `exp`, a minute on. */
            expiresAt: number;
        };
        /** @description The person's first message (trimmed, not empty, at most 20000 characters, no NUL or lone surrogate), for the factory's orchestrator. */
        NewFactorySession: {
            text: string;
        };
        /** @description What the workspace is connected to. */
        Connections: {
            /** @description Whether the person may connect and disconnect: an owner or admin. */
            canManage: boolean;
            github: {
                /** @description Whether this server has the GitHub App’s settings. */
                configured: boolean;
                installations: components["schemas"]["GitHubConnection"][];
            };
        };
        /** @description A GitHub App installation the workspace holds. */
        GitHubConnection: {
            id: number;
            account: components["schemas"]["GitHubAccount"];
            /** Format: date-time */
            connectedAt: string;
            /** @description Where on GitHub its repositories are chosen, and it is uninstalled. */
            settingsUrl: string;
            repositories: components["schemas"]["GitHubRepositories"];
            /**
             * @description Whether the owner of its account accepted Consola’s Workflows permission on GitHub: `accepted`, so a session’s token may change workflow files; `pending`, not accepted yet, so session tokens are minted without it; `unknown` when GitHub did not say (it did not answer, no longer has the installation, or the app is not configured here). Asked of GitHub, and kept a minute.
             * @enum {string}
             */
            workflows: "accepted" | "pending" | "unknown";
        };
        /** @description The GitHub account, an organisation or a person, the app is installed on. */
        GitHubAccount: {
            id: number;
            login: string;
            /** @enum {string} */
            type: "Organization" | "User";
        };
        /** @description What GitHub says the installation covers now: its repositories, `gone` when GitHub no longer has the installation (uninstalled or suspended there), or `unavailable` when GitHub did not say. Asked of GitHub each time, never stored. */
        GitHubRepositories: {
            /** @enum {string} */
            kind: "listed";
            repositories: components["schemas"]["GitHubRepository"][];
        } | {
            /** @enum {string} */
            kind: "gone";
        } | {
            /** @enum {string} */
            kind: "unavailable";
        };
        GitHubRepository: {
            id: number;
            fullName: string;
            private: boolean;
            url: string;
        };
        GitHubInstallAddress: {
            /** @description Where a Connect starts: GitHub’s sign-in authorization for the app, from which GitHub always sends the person back, so an installation they already have can be connected. */
            url: string;
            /** @description The app’s install page on GitHub, to install it on another account. GitHub sends the person back from it only after a new installation. */
            installUrl: string;
        };
        /** @description What the person may choose to connect. */
        GitHubChoice: {
            candidates: components["schemas"]["GitHubInstallCandidate"][];
        };
        /** @description An installation of the app on an account the person administers, which this workspace does not hold. */
        GitHubInstallCandidate: {
            id: number;
            account: components["schemas"]["GitHubAccount"];
            /** @description Whether another Consola workspace holds it (never which), so it is shown and not offered. */
            heldElsewhere: boolean;
        };
        /** @description Connected now, or the workspace held it already. */
        GitHubChoiceConnected: {
            /** @enum {string} */
            result: "connected" | "already_connected";
        };
        /** @description GitHub’s ping, as a webhook is set up: recorded for no workspace. */
        GitHubWebhookPong: {
            /** @enum {string} */
            result: "pong";
        };
        /** @description The event is recorded for the workspace that holds its installation. */
        GitHubWebhookRecorded: {
            /** @enum {string} */
            result: "recorded";
        };
        /** @description A factory’s Slack app, and how to set it up. */
        SlackAppStatus: {
            /** @description Whether the person may set the app up, change it and disconnect it: an owner or admin. */
            canManage: boolean;
            /**
             * @description `not_set_up`: no credentials yet; `awaiting_install`: saved, not added to Slack yet; `installed`; `needs_reinstall`: Slack refused the bot token, so the app has to be added again.
             * @enum {string}
             */
            state: "not_set_up" | "awaiting_install" | "installed" | "needs_reinstall";
            /** @description The bot’s handle, without the `@`: as Slack said it at the install, else the manifest’s. */
            handle: string;
            /** @description The app’s client ID, once saved. Never a secret: no secret is ever answered. */
            clientId: string | null;
            appId: string | null;
            /** @description The app’s page in Slack, once installed: where it is renamed and deleted. */
            appSettingsUrl: string | null;
            team: components["schemas"]["SlackTeam"] | null;
            installedAt: string | null;
            /** @description Whether the bot shows Slack’s own working status in its threads: Slack granted it `assistant:write` when it was added. Without it, the bot shows that it works with reactions alone, until its app is updated from the manifest and added to Slack again. */
            nativeStatus: boolean;
            setup: {
                manifest: components["schemas"]["SlackManifest"];
                /** @description Slack’s “create an app from a manifest” page, with the manifest filled in. */
                createAppUrl: string;
                /** @description Where Slack sends the app’s events. */
                requestUrl: string;
                /** @description Where Slack sends a person back after “Add to Slack”. */
                redirectUrl: string;
            };
        };
        /** @description A Slack workspace: its id (`T…`) and its name. */
        SlackTeam: {
            id: string;
            name: string;
        };
        /** @description The manifest the factory’s app is created from, in Slack’s format: named after the factory, its bot’s handle the factory’s name as a slug. */
        SlackManifest: {
            display_information: {
                name: string;
                description: string;
                long_description: string;
                /** @enum {string} */
                background_color: "#111111";
            };
            features: {
                app_home: {
                    /** @enum {boolean} */
                    home_tab_enabled: false;
                    /** @enum {boolean} */
                    messages_tab_enabled: true;
                    /** @enum {boolean} */
                    messages_tab_read_only_enabled: false;
                    /** @enum {boolean} */
                    agent_tasks_enabled: false;
                };
                bot_user: {
                    display_name: string;
                    /** @enum {boolean} */
                    always_online: false;
                };
                /** @description Declares the app an agent, so it may show Slack’s own working status and its Stop button in its threads, with the prompts it suggests in a direct message. */
                agent_view: {
                    agent_description: string;
                    suggested_prompts: {
                        title: string;
                        message: string;
                    }[];
                };
            };
            oauth_config: {
                redirect_urls: string[];
                scopes: {
                    bot: ("app_mentions:read" | "assistant:write" | "channels:history" | "channels:read" | "chat:write" | "groups:history" | "groups:read" | "im:history" | "im:read" | "im:write" | "mpim:history" | "reactions:read" | "reactions:write" | "users:read")[];
                };
            };
            settings: {
                event_subscriptions: {
                    request_url: string;
                    bot_events: ("app_mention" | "message.im" | "message.channels" | "message.groups" | "reaction_added" | "member_joined_channel" | "agent_session_stopped" | "app_home_opened")[];
                };
                /** @enum {boolean} */
                org_deploy_enabled: false;
                /** @enum {boolean} */
                socket_mode_enabled: false;
                /** @enum {boolean} */
                token_rotation_enabled: false;
            };
        };
        InvalidSlackCredentials: {
            /** @enum {string} */
            error: "invalid_credentials";
            problems: ("client_id_missing" | "client_id_invalid" | "client_secret_missing" | "client_secret_invalid" | "signing_secret_missing" | "signing_secret_invalid")[];
        };
        /** @description From the app’s Basic Information page in Slack, under App Credentials. */
        SlackCredentials: {
            clientId: string;
            clientSecret: string;
            signingSecret: string;
        };
        SlackInstallAddress: {
            url: string;
        };
        /** @description A one-time link, as its page shows it. */
        SlackLinkRequest: {
            /**
             * @description A link works once (`used` after), for 15 minutes (`expired` after).
             * @enum {string}
             */
            state: "open" | "used" | "expired";
            /** @description The workspace the link links in. */
            workspaceId: string;
            /** @description Whether that is the session’s active workspace. Only then can it be confirmed; otherwise the page offers to switch (`PUT /api/me/workspace`). */
            inActiveWorkspace: boolean;
            slackTeamId: string;
            slackUserId: string;
            /** @description The Slack workspace’s name, as an app of the active workspace holds it; else null. */
            slackTeamName: string | null;
            /** @description The factory whose bot sent it, when the caller sees it in the active workspace; else null. */
            factory: {
                id: string;
                name: string;
            } | null;
            /** Format: date-time */
            expiresAt: string;
        };
        /** @description A Slack account linked to the person in the active workspace. No Slack name is kept. */
        SlackLink: {
            id: string;
            slackTeamId: string;
            /** @description The Slack workspace’s name, as an app of the workspace holds it; else null. */
            slackTeamName: string | null;
            slackUserId: string;
            /** Format: date-time */
            linkedAt: string;
        };
        SlackLinks: {
            links: components["schemas"]["SlackLink"][];
        };
        /** @description Slack’s check of the request URL (`url_verification`), answered with its challenge. */
        SlackChallenge: {
            /** @description The `challenge` Slack sent, as it sent it. */
            challenge: string;
        };
        /** @description What became of one of Slack’s events. */
        SlackEventReceived: {
            /**
             * @description `accepted`: the event is recorded now, and handled after this answer. `duplicate`: the factory had this event already (Slack sent it again): nothing changed. `ignored`: a kind of request Consola does not take.
             * @enum {string}
             */
            result: "accepted" | "duplicate" | "ignored";
        };
        /** @description The workspace’s connections as the caller sees them. */
        McpConnections: {
            /** @description Whether the person may add, change, grant, check and remove: an owner or admin. */
            canManage: boolean;
            /** @description Whether a relay is configured on this server, so a connection can be checked. */
            relayConfigured: boolean;
            connections: components["schemas"]["McpConnection"][];
        };
        /** @description A connected MCP server. Never its key: no answer holds one. */
        McpConnection: {
            connectionId: string;
            /** @description The name agents’ files use for the server. */
            name: string;
            displayName: string;
            url: string;
            /** @description The header the key travels in, lowercase. */
            header: string;
            /** @enum {string} */
            scheme: "bearer" | "raw";
            /**
             * @description How it proves who it is, and so who it acts as in the service: whoever an API key belongs to, which Consola does not know (`api_key`); the person who signed in (`oauth`, `actsAs`); or a service account, by its client ID and secret (`client_credentials`, `serviceAccount`).
             * @enum {string}
             */
            auth: "api_key" | "oauth" | "client_credentials";
            /** @description The id of the person whose sign-in it acts as, in the service, for every run of the agents granted it; null before anyone signed in, and for an API key or a service account, which act as no person Consola knows of. */
            actsAs: string | null;
            /** @description The service account it acts as (`client_credentials`); null for any other, and for one whose address changed since its credentials were saved, until they are entered again. */
            serviceAccount: {
                clientId: string;
                /** @description The host its client secret is sent to, as it was shown when the credentials were saved. It never changes by itself. */
                tokenHost: string;
                /** @description The scopes it asks for, separated by a space, or null for none by name. */
                scope: string | null;
            } | null;
            /** @description Counts each change of what the connection acts with, or of its address. A change sends back the one the person was shown. */
            credentialVersion: number;
            owner: components["schemas"]["McpOwner"];
            /**
             * @description How it was last found. `needs_reconnect` stops its use: no run gets its credential until someone signs in to it again, enters its credentials again, or finds by Check that they work after all.
             * @enum {string}
             */
            health: "unchecked" | "ok" | "unreachable" | "refused" | "needs_reconnect";
            /** @description Why it is as `health` says, when there is more to say. With `needs_reconnect`: the person it acted as left the workspace (`person_left`), or its service account’s client ID and secret, or the token they gave, were refused (`credentials_refused`). With `unreachable`: the address its token comes from did not answer, so its server was not asked (`token_unreachable`). */
            reconnectReason: ("person_left" | "credentials_refused" | "token_unreachable") | null;
            /** @description What the last check read, or null before any check read tools. */
            tools: {
                names: {
                    name: string;
                    readOnly: boolean;
                }[];
                /** Format: date-time */
                checkedAt: string;
                /** @description The relay has since seen the server list other tools than these. */
                changed: boolean;
            } | null;
            /** @description The factories it is granted to that the caller sees. */
            grants: components["schemas"]["McpGrant"][];
        };
        /** @description Whom a connection belongs to: the whole workspace, or one factory. */
        McpOwner: {
            /** @enum {string} */
            kind: "workspace";
        } | {
            /** @enum {string} */
            kind: "factory";
            factoryId: string;
        };
        /** @description A factory that may use a connection, and how. */
        McpGrant: {
            factoryId: string;
            /**
             * @description `read`: only the tools that read; `write`: every tool the server lists.
             * @enum {string}
             */
            access: "read" | "write";
        };
        InvalidMcpConnection: {
            /** @enum {string} */
            error: "invalid_connection";
            problems: components["schemas"]["McpDraftProblem"][];
        };
        /** @description What is wrong with one field of a connection. */
        McpDraftProblem: {
            /** @enum {string} */
            field: "name" | "displayName" | "url" | "header" | "apiKey" | "clientId" | "clientSecret" | "scope";
            message: string;
        };
        /** @description A server to connect. `name` is what agents’ files call it (a lowercase name of at most 64 characters); `header` defaults to `authorization` and `scheme` to `bearer`. The key or the client secret is sealed before it is stored and never answered. */
        McpConnectionDraft: {
            name: string;
            displayName: string;
            url: string;
            header?: string;
            /** @enum {string} */
            scheme?: "bearer" | "raw";
            /**
             * @description `api_key` (the default) keeps `apiKey`; `oauth` takes none, and is signed in to afterwards (`POST /api/mcp-connections/{connectionId}/sign-in`); `client_credentials` keeps `clientId` and `clientSecret`, with the token address of the server’s own metadata, which must be on `tokenHost`.
             * @default api_key
             * @enum {string}
             */
            auth: "api_key" | "oauth" | "client_credentials";
            /** @default  */
            apiKey: string;
            clientId?: string;
            clientSecret?: string;
            /** @description Scopes to ask for, separated by one space. Left out or empty, none by name. */
            scope?: string;
            /** @description For `client_credentials`: the host the client secret goes to, as `sign-in-options` answered it and the person was shown it. */
            tokenHost?: string;
            /**
             * @description The person was shown that the host the client secret goes to and the server are two sites (`sameSite: false`), so the server may get a token for someone else’s service, and said yes. It means nothing where they are one site, and `saveAnyway` does not say it.
             * @enum {boolean}
             */
            acceptsOtherSite?: true;
            /**
             * @default {
             *       "kind": "workspace"
             *     }
             */
            owner: {
                /** @enum {string} */
                kind: "workspace";
            } | {
                /** @enum {string} */
                kind: "factory";
                factoryId: string;
            };
            /** @default [] */
            grants: {
                factoryId: string;
                /** @enum {string} */
                access: "read" | "write";
            }[];
        };
        /** @description What to change. The `name` and the owner stay. Naming the address, header, scheme or a new key checks the connection again. One that signs in or acts as a service account takes no key, header or scheme here; another address forgets its sign-in or its credentials. */
        McpConnectionChange: {
            /** @description The connection’s `credentialVersion`, as the person was shown it. Another one now means someone changed what it acts with, or its address, meanwhile: `connection_changed`, and nothing is asked, sent or saved. */
            credentialVersion: number;
            displayName?: string;
            url?: string;
            header?: string;
            /** @enum {string} */
            scheme?: "bearer" | "raw";
            /** @description A new key. Left out or empty, the key it has is kept, unless `url` is another address: a key is kept for the address it was given for, so another needs one. */
            apiKey?: string;
            /** @description The address the connection had when the person opened the form. Where it holds a key, it is needed with a new `apiKey`, `header` or `scheme`, since each has a key sent: left out, the edit is refused (a problem on `apiKey`, or on `header` with no key). One that is no longer the connection’s is `address_changed`, and nothing is saved or asked. */
            shownUrl?: string;
        };
        /** @description What a connection acts with from now on. `saveAnyway` saves credentials the check could not use, as adding a connection does. */
        McpCredentials: components["schemas"]["McpKeyCredentials"] | components["schemas"]["McpServiceAccountCredentials"];
        /** @description An API key to act with: as whoever it belongs to. `header` defaults to `authorization` and `scheme` to `bearer`. */
        McpKeyCredentials: {
            /**
             * @description discriminator enum property added by openapi-typescript
             * @enum {string}
             */
            auth: "api_key";
            /** @description The connection’s `credentialVersion`, as the person was shown it. Another one now means someone changed what it acts with, or its address, meanwhile: `connection_changed`, and nothing is asked, sent or saved. */
            credentialVersion: number;
            /** @description The connection’s address, as the person was shown it. */
            url: string;
            apiKey: string;
            header?: string;
            /** @enum {string} */
            scheme?: "bearer" | "raw";
            saveAnyway?: boolean;
        };
        /** @description A service account to act as: its client ID and secret. */
        McpServiceAccountCredentials: {
            /**
             * @description discriminator enum property added by openapi-typescript
             * @enum {string}
             */
            auth: "client_credentials";
            /** @description The connection’s `credentialVersion`, as the person was shown it. Another one now means someone changed what it acts with, or its address, meanwhile: `connection_changed`, and nothing is asked, sent or saved. */
            credentialVersion: number;
            /** @description The connection’s address, as the person was shown it. */
            url: string;
            /** @description The host the client secret goes to, as `sign-in-options` answered it. */
            tokenHost: string;
            clientId: string;
            clientSecret: string;
            scope?: string;
            /**
             * @description The person was shown that the host the client secret goes to and the server are two sites (`sameSite: false`), so the server may get a token for someone else’s service, and said yes. It means nothing where they are one site, and `saveAnyway` does not say it.
             * @enum {boolean}
             */
            acceptsOtherSite?: true;
            saveAnyway?: boolean;
        };
        /** @description The factories that may use the connection, as a whole. A factory’s own connection keeps its one grant, for its factory. */
        McpGrantsChange: {
            grants: {
                factoryId: string;
                /** @enum {string} */
                access: "read" | "write";
            }[];
        };
        /** @description The Connections section of a factory’s page. */
        FactoryMcpConnections: {
            canManage: boolean;
            connections: components["schemas"]["McpFactoryConnection"][];
            agents: components["schemas"]["McpAgentServers"][];
        };
        /** @description A connection a factory may use, with the access its grant gives and whether the factory’s own connection of the same name shadows it. */
        McpFactoryConnection: {
            connectionId: string;
            /** @description The name agents’ files use for the server. */
            name: string;
            displayName: string;
            url: string;
            /** @description The header the key travels in, lowercase. */
            header: string;
            /** @enum {string} */
            scheme: "bearer" | "raw";
            /**
             * @description How it proves who it is, and so who it acts as in the service: whoever an API key belongs to, which Consola does not know (`api_key`); the person who signed in (`oauth`, `actsAs`); or a service account, by its client ID and secret (`client_credentials`, `serviceAccount`).
             * @enum {string}
             */
            auth: "api_key" | "oauth" | "client_credentials";
            /** @description The id of the person whose sign-in it acts as, in the service, for every run of the agents granted it; null before anyone signed in, and for an API key or a service account, which act as no person Consola knows of. */
            actsAs: string | null;
            /** @description The service account it acts as (`client_credentials`); null for any other, and for one whose address changed since its credentials were saved, until they are entered again. */
            serviceAccount: {
                clientId: string;
                /** @description The host its client secret is sent to, as it was shown when the credentials were saved. It never changes by itself. */
                tokenHost: string;
                /** @description The scopes it asks for, separated by a space, or null for none by name. */
                scope: string | null;
            } | null;
            /** @description Counts each change of what the connection acts with, or of its address. A change sends back the one the person was shown. */
            credentialVersion: number;
            owner: components["schemas"]["McpOwner"];
            /**
             * @description How it was last found. `needs_reconnect` stops its use: no run gets its credential until someone signs in to it again, enters its credentials again, or finds by Check that they work after all.
             * @enum {string}
             */
            health: "unchecked" | "ok" | "unreachable" | "refused" | "needs_reconnect";
            /** @description Why it is as `health` says, when there is more to say. With `needs_reconnect`: the person it acted as left the workspace (`person_left`), or its service account’s client ID and secret, or the token they gave, were refused (`credentials_refused`). With `unreachable`: the address its token comes from did not answer, so its server was not asked (`token_unreachable`). */
            reconnectReason: ("person_left" | "credentials_refused" | "token_unreachable") | null;
            /** @description What the last check read, or null before any check read tools. */
            tools: {
                names: {
                    name: string;
                    readOnly: boolean;
                }[];
                /** Format: date-time */
                checkedAt: string;
                /** @description The relay has since seen the server list other tools than these. */
                changed: boolean;
            } | null;
            /** @description The factories it is granted to that the caller sees. */
            grants: components["schemas"]["McpGrant"][];
            /** @enum {string} */
            access: "read" | "write";
            /** @description True for a workspace connection whose name the factory’s own connection also uses: agents use the own one, so this one is listed but not used. */
            shadowed: boolean;
        };
        /** @description An agent of the factory’s latest files, the servers it names and what stops them. */
        McpAgentServers: {
            agent: string;
            servers: {
                name: string;
                /** @description The connection it resolves to, or null when it does not (see `problems`). */
                connectionId: string | null;
                tools: string[];
            }[];
            problems: components["schemas"]["McpServerProblem"][];
        };
        /** @description What keeps an agent from a server it names. */
        McpServerProblem: {
            server: string | null;
            /** @enum {string} */
            code: "not_connected" | "needs_reconnect" | "tools_unread" | "unknown_tool" | "write_needs_grant" | "no_read_only_tools";
            message: string;
        };
        /** @description The ways a server may be connected, as the relay read it: whether it offers a sign-in Consola can use (`offered`), whether it takes a service account’s client ID and secret, and what is known of its API keys. */
        McpSignInOptions: {
            clientCredentials: components["schemas"]["McpClientCredentialsOption"];
            apiKey: components["schemas"]["McpApiKeyOption"];
            /** @enum {boolean} */
            offered: true;
            /** @description The host of the service’s sign-in page: whose account the server will use. A start sends it back. */
            signInHost: string;
            /** @description Whether that host and the server’s are one site (one registrable domain, by the Public Suffix List). Two sites may be run by different people. */
            sameSite: boolean;
        } | {
            clientCredentials: components["schemas"]["McpClientCredentialsOption"];
            apiKey: components["schemas"]["McpApiKeyOption"];
            /** @enum {boolean} */
            offered: false;
            /**
             * @description Why not: it asks for no sign-in (`no_sign_in`), its metadata names another server (`resource_mismatch`) or another issuer (`issuer_mismatch`), no PKCE (`no_pkce`), metadata Consola cannot use (`unsupported`), an address that is not https or not public (`unsafe_address`), it did not answer (`unreachable`), no client Consola can be (`no_client`), or it takes only apps at a public https address, which this deployment has none of (`needs_public_address`).
             * @enum {string}
             */
            reason: "no_sign_in" | "resource_mismatch" | "issuer_mismatch" | "no_pkce" | "unsupported" | "unsafe_address" | "unreachable" | "no_client" | "needs_public_address";
        };
        /** @description Whether a server takes a service account’s client ID and secret. */
        McpClientCredentialsOption: {
            /** @enum {boolean} */
            offered: true;
            /** @description The host the client secret goes to, from the server’s own metadata. Adding and changing credentials send it back. */
            tokenHost: string;
            /** @description Whether that host and the server’s are one site, as for a sign-in. Where they are not, saving needs `acceptsOtherSite`. */
            sameSite: boolean;
        } | {
            /** @enum {boolean} */
            offered: false;
            /**
             * @description Why not: the service it signs in with lists no client credentials (`not_offered`), it asks for no sign-in (`no_sign_in`), its metadata names another server (`resource_mismatch`) or another issuer (`issuer_mismatch`), metadata Consola cannot use (`unsupported`), an address that is not https or not public (`unsafe_address`), or it did not answer (`unreachable`).
             * @enum {string}
             */
            reason: "not_offered" | "no_sign_in" | "resource_mismatch" | "issuer_mismatch" | "unsupported" | "unsafe_address" | "unreachable";
        };
        /** @description An API key can always be tried: no server says whether it takes one. The header and scheme are the service’s where they are known, and the usual ones otherwise. */
        McpApiKeyOption: {
            header: string;
            /** @enum {string} */
            scheme: "bearer" | "raw";
            /** @description What Consola knows of keys at this exact address, or null for nothing. */
            known: {
                /**
                 * @description Whose the key is at this service: a service account’s (`service_account_key`), a token an owner makes for the MCP server (`mcp_token`), a team’s (`team_key`), or its documentation names a sign-in alone (`none_documented`).
                 * @enum {string}
                 */
                key: "service_account_key" | "mcp_token" | "team_key" | "none_documented";
                /** @description The vendor’s page that says so. */
                link: string;
                /** @description The day that page was read. */
                readOn: string;
            } | null;
        };
        /** @description The server’s address. */
        McpSignInOptionsAsk: {
            url: string;
        };
        McpSignInStart: {
            /** @description The service’s sign-in page, https. */
            url: string;
        };
        /** @description What the person was shown: whose account which server will use. */
        McpSignInAsk: {
            /** @description The connection’s address, as the person was shown it. */
            url: string;
            /** @description The sign-in page’s host, as `sign-in-options` answered it. */
            signInHost: string;
            /** @description The connection’s `credentialVersion`, as the person was shown it. Another one now means someone changed what it acts with, or its address, meanwhile: `connection_changed`, and nothing is asked, sent or saved. */
            credentialVersion: number;
        };
        McpClientMetadata: {
            client_id: string;
            client_name: string;
            client_uri: string;
            redirect_uris: string[];
            grant_types: string[];
            response_types: string[];
            /** @enum {string} */
            token_endpoint_auth_method: "none";
        };
        /** @description The workspace’s plugins and their sources. */
        PluginsView: {
            /** @description Whether the person may add plugins from GitHub, and install, update and remove them: an owner or admin. */
            canManage: boolean;
            /**
             * @description Whether a private repository can be read: the workspace has GitHub connected, has not, or this server has no GitHub App.
             * @enum {string}
             */
            gitHub: "connected" | "not_connected" | "not_configured";
            /** @description The lists Consola keeps, then the workspace’s private sources, then the links a plugin is installed from. */
            sources: components["schemas"]["PluginSourceView"][];
            plugins: components["schemas"]["PluginSummary"][];
            components: components["schemas"]["PluginComponents"];
        };
        /** @description Where plugins come from, as it is stored. */
        PluginSourceView: {
            sourceId: string;
            /**
             * @description `list`: a public list Consola keeps, which every workspace sees. `link`: a public repository, or a folder of one, that someone linked. `private`: a private repository of the workspace.
             * @enum {string}
             */
            kind: "list" | "link" | "private";
            /** @description On GitHub, as `owner/name`. */
            repository: string;
            /** @description The branch, tag or commit it is read at, or left out for the repository’s default branch. */
            ref?: string;
            /** @description The folder a link names. Left out for the whole repository. */
            path?: string;
            title: string;
            description: string;
            pluginCount: number;
            /** @description Of a private source, how many of its plugins a sync has read. Null for a list or a link, whose plugins are read as someone opens them. */
            readCount: number | null;
            problems: components["schemas"]["PluginProblem"][];
            /**
             * @description `ok`: its last sync finished. `syncing`: a sync runs now, or the first is on its way. `failed`: its last sync did not finish, and it keeps what was stored (`syncProblem` says why, `syncWaiting` whether anything went wrong).
             * @enum {string}
             */
            syncState: "ok" | "syncing" | "failed";
            /** @description True only beside `failed`: nothing went wrong. A limit stopped its last sync (GitHub’s, the share of reads it may use, or what one sync reads), and it goes on by itself at `nextSyncAt`. False beside `failed`: something went wrong. */
            syncWaiting: boolean;
            /** @description When the list of a `list` or a `link` was last read, or when a private source’s last whole sync ended. Null before the first. */
            syncedAt: string | null;
            /** @description Why its last sync did not finish, in words, or null. */
            syncProblem: string | null;
            /** @description When it syncs next on its own, or null while a sync runs and for a link nothing is installed from, which syncs no more on its own. Syncs start in rounds, every ten minutes, so it may be a little past: then the next round has it. */
            nextSyncAt: string | null;
        };
        /** @description Something that could not be read, where and why. */
        PluginProblem: {
            /** @description Where, inside the repository or the plugin. */
            path: string;
            message: string;
        };
        /** @description A plugin installed for the workspace. */
        PluginSummary: {
            installId: string;
            /** @description The name its source lists it under. */
            name: string;
            /** @description Its display name, or its name when it has none. */
            title: string;
            description: string;
            version?: string;
            sourceId: string;
            /** @description The GitHub repository its files came from, as `owner/name`. */
            repository: string;
            /** @description The commit its files were read at, 40 hex digits. */
            commit: string;
            /**
             * Format: date-time
             * @description When it was installed, or last updated.
             */
            installedAt: string;
            /** @description The id of the person who installed it, or last updated it. */
            installedBy: string;
            /** @description The commit an update would move it to, or null when nothing new was found. */
            updateAvailable: string | null;
            counts: components["schemas"]["PluginCounts"];
            /** @description How many parts of it could not be read. */
            problems: number;
        };
        /** @description How many of each a plugin brings. */
        PluginCounts: {
            skills: number;
            mcpServers: number;
            agents: number;
            commands: number;
            hooks: number;
        };
        /** @description The skills and MCP servers every installed plugin brought. */
        PluginComponents: {
            skills: components["schemas"]["PluginSkillRow"][];
            mcpServers: components["schemas"]["PluginMcpRow"][];
        };
        PluginSkillRow: {
            installId: string;
            /** @description The plugin’s title. */
            plugin: string;
            /** @description Its source’s title. */
            source: string;
            name: string;
            description: string;
            /** @description Its folder inside the plugin. */
            path: string;
            /** @description Only a person may run it: it is never offered to an agent. */
            personOnly: boolean;
        };
        PluginMcpRow: {
            installId: string;
            /** @description The plugin’s title. */
            plugin: string;
            /** @description Its source’s title. */
            source: string;
            name: string;
            /**
             * @description `incomplete`: the plugin names a server without saying how to reach it.
             * @enum {string}
             */
            transport: "http" | "sse" | "stdio" | "incomplete";
            url?: string;
            /** @description As written, placeholders unfilled. A literal credential is left out. */
            headers: {
                [key: string]: string;
            };
            command?: string;
            args: string[];
            /** @description The placeholder names a person has to fill. */
            needs: string[];
            /** @description Whether the server can be connected as an MCP connection: one reached over HTTP at an `https` address. */
            connectable: boolean;
        };
        /** @description Every plugin the workspace could install, as they are stored. */
        AvailablePlugins: {
            /** @description Those of the lists Consola keeps, then those of each private source in the order they were added. No link’s. The sources themselves are `GET /api/plugins`’s. */
            plugins: components["schemas"]["AvailablePlugin"][];
        };
        /** @description A plugin a source lists, installed or not. */
        AvailablePlugin: {
            sourceId: string;
            name: string;
            title: string;
            description: string;
            version?: string;
            category?: string;
            keywords: string[];
            author?: string;
            place: components["schemas"]["PluginPlace"];
            /** @description The install, when the workspace has it installed from this source. */
            installId: string | null;
            /**
             * @description `ready`: its files are stored, which a preview reads. `refused`: it cannot be installed (`problem` says why). `not_read`: no files Consola may offer now are stored. Opening it reads them (`POST …/plugins/{name}/read`); a private source’s sync does.
             * @enum {string}
             */
            state: "ready" | "refused" | "not_read";
            /** @description The commit its stored files are of, or null when none are stored. */
            commit: string | null;
            /** @description Why it cannot be installed, in words, or null. */
            problem: string | null;
            /** @description What it brings, as its files were last stored: null unless `ready`, and for a member where the source is private. */
            counts: components["schemas"]["PluginCounts"] | null;
            /** @description The hosts of its remote MCP servers, in lowercase, each once: only of an https address whose host has nothing left to fill in. Empty where `counts` is null. */
            serverHosts: string[];
        };
        /** @description Where a plugin’s files are: a folder of its source’s own repository, another GitHub repository, or somewhere Consola does not read from, and why. */
        PluginPlace: {
            /** @enum {string} */
            kind: "path";
            path: string;
        } | {
            /** @enum {string} */
            kind: "github";
            repository: string;
            path?: string;
            ref?: string;
            sha?: string;
        } | {
            /** @enum {string} */
            kind: "unsupported";
            message: string;
        };
        /** @description A source, and the plugins it lists. */
        PluginSourceDetail: {
            canManage: boolean;
            source: components["schemas"]["PluginSourceView"];
            /** @description In the source’s own order. One alone when a link named that one. */
            plugins: components["schemas"]["AvailablePlugin"][];
        };
        InvalidSource: {
            /** @enum {string} */
            error: "invalid_source";
            problems: components["schemas"]["PluginProblem"][];
        };
        GitHubLimited: {
            /** @enum {string} */
            error: "github_rate_limited";
            message: string;
            /** @description When Consola may read GitHub again, or null when it is not known. */
            resetsAt: string | null;
        };
        NewPluginLink: {
            /** @description A GitHub repository (`owner/name`, or its https://github.com address), or the address of a plugin’s folder in one. */
            link: string;
        };
        SourceInUse: {
            /** @enum {string} */
            error: "source_in_use";
            plugins: {
                installId: string;
                title: string;
            }[];
        };
        /** @description How the reading of one plugin stands. */
        PluginReading: {
            /**
             * @description `ready`: it can be previewed and installed, with what it needs. `refused`: it cannot be (`problem`). `reading`: it is being read: ask again in two seconds. `waiting`: a limit stops it: ask again at `resumesAt`, or in 30 seconds when that is null. `failed`: GitHub did not answer. Nothing goes on without a page asking.
             * @enum {string}
             */
            state: "ready" | "refused" | "reading" | "waiting" | "failed";
            /** @description Why it cannot be installed, in words. Only for `refused`. */
            problem: string | null;
            /** @description When it may be read again. Only for `waiting`, when it is known. */
            resumesAt: string | null;
        };
        /** @description Everything installing a plugin would bring. */
        PluginPreview: {
            sourceId: string;
            /** @description The source’s title. */
            source: string;
            /** @description The GitHub repository that lists it, as `owner/name`: whoever writes it is who is trusted. */
            listRepository: string;
            /** @description The commit the source’s list is of, 40 hex digits. Sent back to approve. */
            listCommit: string;
            canManage: boolean;
            name: string;
            title: string;
            /** @description The plugins it needs that would not be installed with it, and why. */
            missing: components["schemas"]["MissingPlugin"][];
            /** @description The install, when the workspace has it installed from this source. */
            installId: string | null;
            installedCommit: string | null;
            /** @description Every plugin an install would bring, in order: the plugin, then the plugins it needs. */
            plugins: components["schemas"]["PreviewedPlugin"][];
        };
        /** @description A plugin another needs that cannot be installed. */
        MissingPlugin: {
            name: string;
            /** @description The name of the plugin that needs it. */
            neededBy: string;
            /** @description Why it is not installed. */
            message: string;
        };
        /** @description A plugin as its repository holds it at one commit, before it is installed. Nothing of it is kept. */
        PreviewedPlugin: {
            name: string;
            title: string;
            description: string;
            version?: string;
            author?: string;
            /** @description Only ever an http(s) address. */
            homepage?: string;
            license?: string;
            keywords: string[];
            /** @description The name of the plugin that needs it, or null for the plugin itself. */
            neededBy: string | null;
            repository: string;
            /** @description Its folder in the repository, empty for the root. */
            path: string;
            /** @enum {string} */
            visibility: "public" | "private";
            /** @description The commit read, 40 hex digits. Sent back under its name in `plugins`. */
            commit: string;
            /** @description What to say where its files are from another repository than its source’s, or the source is one commit: Consola has not checked the commit. Null otherwise. */
            uncheckedCommit: string | null;
            dependencies: components["schemas"]["PluginDependencyView"][];
            counts: components["schemas"]["PluginCounts"];
            carried: components["schemas"]["PluginCarried"];
            skills: components["schemas"]["PluginSkillPart"][];
            mcpServers: components["schemas"]["PluginMcpPart"][];
            agents: components["schemas"]["PluginAgentPart"][];
            commands: components["schemas"]["PluginCommandPart"][];
            hooks: components["schemas"]["PluginHookPart"][];
            /** @description Other parts it holds that Consola does not use. */
            unused: string[];
            problems: components["schemas"]["PluginProblem"][];
        };
        /** @description A plugin this one needs. */
        PluginDependencyView: {
            name: string;
            /** @description The marketplace the plugin itself says it is in, when it says one. */
            marketplace?: string;
            /**
             * @description `installed` for the workspace; `available` in the same source, so it is installed with the plugin; `missing`: neither.
             * @enum {string}
             */
            status: "installed" | "available" | "missing";
            installId: string | null;
        };
        /** @description Everything agent runs are given of a plugin, and nothing else: what an approval covers. */
        PluginCarried: {
            /** @description Of everything a run is given of the plugin, 64 hex digits. Sent back in `plugins`. */
            digest: string;
            /** @description Why agents are given none of it, in words, when it has skills for them: none of its files is listed then. */
            refused: string | null;
            /** @description What its files hold together. */
            characters: number;
            /** @description The skills offered to agents, each with its folder’s files. */
            skills: components["schemas"]["PluginCarriedSkill"][];
            /** @description The files of no skill’s folder, which every skill may read. */
            shared: components["schemas"]["PluginCarriedFile"][];
        };
        PluginCarriedSkill: {
            /** @description `<plugin>:<skill>`, as agents see it. */
            name: string;
            description: string;
            /** @description Its SKILL.md, in the plugin. */
            path: string;
            /** @description How many files of its folder are not text, and are not given. */
            binaries: number;
            /** @description How many files of servers or hooks its SKILL.md names, which are not given. */
            withheld: number;
            files: components["schemas"]["PluginCarriedFile"][];
        };
        /** @description A file agent runs are given of a plugin. */
        PluginCarriedFile: {
            /** @description Its path in the plugin. */
            path: string;
            /** @description Of its text as UTF-8, 64 hex digits. */
            sha256: string;
            characters: number;
            /** @description As a run gets it, its placeholders filled in. Untrusted. */
            text: string;
        };
        PluginSkillPart: {
            name: string;
            description: string;
            /** @description Its folder inside the plugin. */
            path: string;
            /** @description Only a person may run it: it is never offered to an agent. */
            personOnly: boolean;
            /** @description Its files’ paths in the plugin. */
            files: string[];
            /** @description Its SKILL.md, untrusted. */
            text: string;
        };
        PluginMcpPart: {
            name: string;
            /**
             * @description `incomplete`: the plugin names a server without saying how to reach it.
             * @enum {string}
             */
            transport: "http" | "sse" | "stdio" | "incomplete";
            url?: string;
            /** @description As written, placeholders unfilled. A literal credential is left out. */
            headers: {
                [key: string]: string;
            };
            command?: string;
            args: string[];
            /** @description The placeholder names a person has to fill. */
            needs: string[];
            /** @description Whether the server can be connected as an MCP connection: one reached over HTTP at an `https` address. */
            connectable: boolean;
        };
        PluginAgentPart: {
            name: string;
            description: string;
            /** @description Its file inside the plugin. */
            path: string;
            model?: string;
            /** @description Its file, untrusted. */
            text: string;
        };
        PluginCommandPart: {
            name: string;
            description: string;
            /** @description Its file inside the plugin. */
            path: string;
            /** @description Its file, untrusted. */
            text: string;
        };
        PluginHookPart: {
            event: string;
            matcher?: string;
            type: string;
            /** @description What it would run, for a person to read. Consola runs no plugin hook. */
            command?: string;
        };
        InvalidPlugin: {
            /** @enum {string} */
            error: "invalid_plugin";
            problems: components["schemas"]["PluginProblem"][];
        };
        PluginInstalled: {
            /** @description The plugin, then the plugins it needs that were installed with it. */
            installed: components["schemas"]["PluginSummary"][];
            missing: components["schemas"]["MissingPlugin"][];
        };
        /** @description Exactly what the person saw in a preview, and approves. */
        PluginApproval: {
            /** @description The preview’s `listCommit`. */
            listCommit: string;
            /** @description Each plugin of the preview’s `plugins`, by name, with its `commit` and its `carried.digest`: exactly those, each installed at exactly that commit, giving agents exactly that. */
            plugins: {
                [key: string]: {
                    commit: string;
                    digest: string;
                };
            };
        };
        /** @description An installed plugin, and everything it brought. */
        PluginDetail: {
            installId: string;
            /** @description The name its source lists it under. */
            name: string;
            /** @description Its display name, or its name when it has none. */
            title: string;
            description: string;
            version?: string;
            sourceId: string;
            /** @description The GitHub repository its files came from, as `owner/name`. */
            repository: string;
            /** @description The commit its files were read at, 40 hex digits. */
            commit: string;
            /**
             * Format: date-time
             * @description When it was installed, or last updated.
             */
            installedAt: string;
            /** @description The id of the person who installed it, or last updated it. */
            installedBy: string;
            /** @description The commit an update would move it to, or null when nothing new was found. */
            updateAvailable: string | null;
            counts: components["schemas"]["PluginCounts"];
            /** @description How many parts of it could not be read. */
            problems: number;
            author?: string;
            /** @description Only ever an http(s) address. */
            homepage?: string;
            license?: string;
            keywords: string[];
            canManage: boolean;
            /** @description Its source’s title. */
            source: string;
            /** @description Its folder in the repository, empty for the root. */
            path: string;
            /** @description The GitHub repository that lists it, as `owner/name`: whoever writes it is who is trusted. */
            listRepository: string;
            /** @description What to say where its files are from another repository than its source’s, or the source is one commit: Consola has not checked the commit. Null otherwise. */
            uncheckedCommit: string | null;
            /**
             * @description Whether agent runs are given it. `nothing`: it has no skill for agents. `refused`: it has, and none of it can be given, as an admin approved it. `not_approved`, `missing`: what is stored is not what was approved, or is not there, until an admin approves it again.
             * @enum {string}
             */
            given: "given" | "nothing" | "refused" | "not_approved" | "missing";
            /** @description Why agent runs are given none of it, in words, or null (`given`, `nothing`). An update approves it again, at the same commit too. */
            notGiven: string | null;
            dependencies: components["schemas"]["PluginDependencyView"][];
            /** @description The installed plugins that need it. */
            neededBy: {
                installId: string;
                title: string;
            }[];
            skills: components["schemas"]["PluginSkillPart"][];
            mcpServers: components["schemas"]["PluginMcpPart"][];
            agents: components["schemas"]["PluginAgentPart"][];
            commands: components["schemas"]["PluginCommandPart"][];
            hooks: components["schemas"]["PluginHookPart"][];
            /** @description Other parts it holds that Consola does not use. */
            unused: string[];
            problemList: components["schemas"]["PluginProblem"][];
        };
        /** @description What updating an installed plugin would do. */
        PluginUpdatePreview: {
            sourceId: string;
            /** @description The source’s title. */
            source: string;
            /** @description The GitHub repository that lists it, as `owner/name`: whoever writes it is who is trusted. */
            listRepository: string;
            /** @description The commit the source’s list is of, 40 hex digits. Sent back to approve. */
            listCommit: string;
            canManage: boolean;
            name: string;
            title: string;
            /** @description The plugins it needs that would not be installed with it, and why. */
            missing: components["schemas"]["MissingPlugin"][];
            installId: string;
            /** @description The commit it is at, 40 hex digits. */
            from: string;
            /** @description The commit it would move to, 40 hex digits. */
            to: string;
            /** @description What the plugin itself would gain, lose and have written again. */
            changes: {
                added: components["schemas"]["PluginPartName"][];
                removed: components["schemas"]["PluginPartName"][];
                changed: components["schemas"]["PluginPartName"][];
                carried: components["schemas"]["PluginCarriedChanges"];
            };
            /** @description The plugin as it would be, then the plugins it newly needs. */
            plugins: components["schemas"]["PreviewedPlugin"][];
        };
        PluginPartName: {
            /** @enum {string} */
            kind: "skill" | "mcpServer" | "agent" | "command" | "hook";
            /** @description Its name. A hook has none, so its event, with what it matches and runs. */
            name: string;
        };
        /** @description What agent runs would be given otherwise. */
        PluginCarriedChanges: {
            /** @description What was approved is what is stored, and agents would be given the very same. While it is false, at least one of `facts`, `skills` and `files` says what is not. */
            unchanged: boolean;
            /** @description Why what agents are given now cannot be compared, in words: what was approved is not what is stored. Every fact, skill and file reads as new then. */
            beforeUnknown: string | null;
            /** @description What names, describes or places the plugin, changed. */
            facts: {
                /** @enum {string} */
                what: "name" | "title" | "description" | "version" | "repository" | "folder" | "marketplace";
                from: string;
                to: string;
            }[];
            /** @description The skills that come (`from` null), go (`to` null), or are named, described or offered otherwise. */
            skills: {
                /** @description Its folder in the plugin. */
                path: string;
                from: components["schemas"]["PluginSkillWritten"] | null;
                to: components["schemas"]["PluginSkillWritten"] | null;
            }[];
            files: {
                /** @description Paths of the first plugin’s `carried`, which holds their texts. */
                added: string[];
                removed: components["schemas"]["PluginCarriedFile"][];
                /** @description Each as it was. `carried` holds it as it would be. */
                changed: {
                    path: string;
                    was: components["schemas"]["PluginCarriedFile"];
                }[];
            };
        };
        PluginSkillWritten: {
            name: string;
            description: string;
            /** @description Only a person may run it. */
            personOnly: boolean;
            /** @description What agents are told of it, or null when they are not given it. */
            given: {
                name: string;
                description: string;
                /** @description How many files of its folder are not text, and are not given. */
                binaries: number;
                /** @description How many files of servers or hooks it names, which are not given. */
                withheld: number;
            } | null;
        };
        PluginUpdated: {
            /** @description The plugin, updated. */
            updated: components["schemas"]["PluginSummary"][];
            /** @description The plugins it newly needs, installed with the update. */
            added: components["schemas"]["PluginSummary"][];
            missing: components["schemas"]["MissingPlugin"][];
        };
        PluginNeeded: {
            /** @enum {string} */
            error: "plugin_needed";
            plugins: {
                installId: string;
                title: string;
            }[];
        };
        /** @description A workspace’s model keys. No answer holds a key. */
        ModelKeys: {
            /** @description Whether this server can keep a key (`CONNECTION_SECRETS_KEY` is set). */
            configured: boolean;
            /** @description The caller may set and remove keys. */
            canManage: boolean;
            /** @description One per harness. */
            keys: components["schemas"]["ModelKey"][];
        };
        /** @description Whether a harness has a key, and when it was entered. Never the key. */
        ModelKey: {
            /** @enum {string} */
            harness: "claude" | "codex";
            /**
             * @description `set`: a key is kept and opens. `not_set`: none. `needs_entering`: one is kept that no longer opens (the server’s secrets key changed), so it is entered again.
             * @enum {string}
             */
            state: "set" | "not_set" | "needs_entering";
            /** @description When the key was entered, in epoch seconds, or null when none is kept. */
            setAt: number | null;
        };
        InvalidModelKey: {
            /** @enum {string} */
            error: "invalid_key";
            /**
             * @description `empty`; `too_short` or `too_long` (8 to 512 characters); `not_text` (not visible ASCII with no space).
             * @enum {string}
             */
            problem: "empty" | "too_short" | "too_long" | "not_text";
        };
        /** @description The key to keep for the harness, as entered. */
        SetModelKey: {
            key: string;
        };
        /** @description Where the gateway forwards a running session's traffic. */
        GatewayRoute: {
            /** @description The origin the session's host listens on, as its runner reported it. */
            hostUrl: string;
            /** @description What every request to `hostUrl` must carry, beside its own, to reach the host through its sandbox's provider: a locked sandbox's credential (E2B's traffic token), the protocol's `HostHeaders`. Empty when it needs none. Never sent to a browser or logged. */
            headers: {
                [key: string]: string;
            };
        };
        /** @description An MCP app document an ended session's record keeps beside it, as the runner carried it out and the app checked it against its entry. */
        GatewayAppDocument: {
            /** @description The id the tool's item names the app's document by. */
            attachmentId: string;
            /** @description The SHA-256 of the document's bytes (its `text` in UTF-8), in lowercase hex, as the record's entry names it. The gateway checks `text` against it before it serves it. */
            sha256: string;
            /** @description The document's length, in bytes of UTF-8. */
            bytes: number;
            /** @description The content security policy the tool declared (t3's `McpAppCsp`, as the record's frame reads it), which the document is served with. Left out when it declared none. */
            csp?: {
                connectDomains?: string[];
                resourceDomains?: string[];
                frameDomains?: string[];
                baseUriDomains?: string[];
            };
            /** @description The document, as the session saved it: untrusted HTML, served only on an origin of its own, never parsed here. */
            text: string;
        };
        /** @description Where the gateway forwards a sandbox link's traffic, for one person. */
        GatewaySandboxLink: {
            /** @description The origin the sandbox's port is exposed at, as its runner reported it: where the gateway forwards the link's traffic, never shown to a browser. */
            url: string;
            /** @description What every request to `url` must carry, beside its own, to reach the port through its sandbox's provider: a locked sandbox's credential (E2B's traffic token), the protocol's `HostHeaders`. Empty when it needs none. Never sent to a browser or logged. */
            headers: {
                [key: string]: string;
            };
        };
        /** @description Each socket asked about, in the order asked, with whether it may stay open. */
        GatewaySocketVerdicts: {
            sockets: {
                sessionId: string;
                personId: string;
                /** @description Whether it may stay open: its session runs, and its person still sees it and is still a member of its workspace. False closes it. */
                keep: boolean;
            }[];
        };
        /** @description The sockets a gateway holds open. */
        GatewaySocketChecks: {
            /** @description At most 500; a gateway holding more asks in more calls. */
            sockets: {
                /** @description The session the socket reaches. */
                sessionId: string;
                /** @description The person whose pass opened it: the pass's `sub`. */
                personId: string;
            }[];
        };
        /** @description Where a run reaches a server, with what credential and which tools. */
        RelayResolve: {
            /** @description The run's cloud session. */
            sessionId: string;
            workspaceId: string;
            /** @description The factory the run is of. */
            factoryId: string;
            /** @description The connection the server resolved to. */
            connectionId: string;
            /** @description The server's address, as its connection holds it. */
            url: string;
            /** @description The headers that carry the connection's credential, to add to every request to `url`. Never logged, and never sent to a sandbox. */
            headers: {
                [key: string]: string;
            };
            /** @description The tools the run may call on this server: those it was given as it started (from the connection's checked tool list, the agents' files and the grant), narrowed by the grant as it is now, so a grant lowered to read keeps only the read-only ones. Never empty. The relay lists and admits these alone. */
            tools: string[];
            /**
             * @description How the connection proves who it is. Only for a service account (`client_credentials`) does the relay say which credential a server refused, and open a new session with the one it is answered: for a key or a person’s sign-in a 401 is that one request’s error alone.
             * @enum {string}
             */
            auth: "api_key" | "oauth" | "client_credentials";
            /** @description How long the relay may keep this answer, at most 60 seconds from now; then it asks again. */
            until: string;
        };
        /** @description Which run ended, for the relay to end all its tokens. */
        RelayEnded: {
            /** @enum {string} */
            error: "ended";
            /** @description The run's workspace. */
            workspaceId: string;
            /** @description The run's cloud session. A run has a token for each of its agents, and all of them end with it. */
            sessionId: string;
        };
        /** @description What a run token reaches on one server. */
        RelayResolveRequest: {
            /** @description The run's token, as its agent's CLI presented it to the relay. */
            token: string;
            /** @description The server's name, as the agent's file writes it and the relay's path holds it. */
            server: string;
            /** @description The server answered 401 to a credential as the relay connected: the SHA-256, in hex, of the headers that carried it, as JSON. A service account’s token that is still the one held is got afresh, once; a fresh one refused in turn makes the connection need attention. Any other credential is answered as it is. */
            refused?: string;
        };
        /** @description Calls agents made through the relay, never their arguments or results. */
        RelayCalls: {
            /** @description At most 500; a relay holding more reports them in more calls. */
            calls: {
                workspaceId: string;
                /** @description The run's cloud session. */
                sessionId: string;
                connectionId: string;
                /** @description The server's name, as the agent's file writes it. */
                server: string;
                /** @description The tool the agent called, at most 128 characters; null for a request that named none (a list), or a name MCP does not allow, which the relay reports as null. */
                tool: string | null;
                /** @description When the call started, as an ISO date. */
                startedAt: string;
                /** @description How long it took, in whole milliseconds. */
                durationMs: number;
                /** @enum {string} */
                outcome: "ok" | "tool_error" | "refused" | "upstream_unreachable" | "timeout" | "too_large";
                /** @description Why the relay refused it, as a `snake_case` code, when `outcome` is `refused`. */
                refusal: string | null;
                /** @description The size of what came back, in bytes. */
                responseBytes: number;
                /** @description The SHA-256, in hex, of the tool list this request read live, hashed as the probe hashes a checked one, dated by the list's `startedAt`; null for any other request. A hash on a call (`tool` set) is not noted. */
                liveHash: string | null;
            }[];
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
        /** @description A short-lived GitHub token for the session's one repository, with when it runs out. */
        RunnerGitToken: {
            /** @description A secret: kept in the sandbox alone, never logged. Opaque visible ASCII, the protocol's `isGitToken`: GitHub's stateless installation tokens are about 520 characters. */
            token: string;
            /** @description In whole seconds since the epoch. */
            expiresAt: number;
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
        /** @description A lease's renewal, the protocol's `Renewal`. */
        RunnerRenewal: {
            /** @description When the lease now runs out. */
            leaseExpiresAt: number;
            /** @description Whether to stop the session: a person stopped it, or it ended. */
            stop: boolean;
            gitToken?: components["schemas"]["RunnerGitToken"] & unknown;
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
    };
    responses: never;
    parameters: never;
    requestBodies: never;
    headers: never;
    pathItems: never;
}
export type $defs = Record<string, never>;
export type operations = Record<string, never>;
