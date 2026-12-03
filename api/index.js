
const { Storage } = require("megajs");
const crypto = require("crypto");

const CREATOR = "JOEL XMD";
const MEGA_FILE = "sesssiondata.json";
const TEMP_FILE = "sesssiondata-temp.json";

// ======================================
// CONFIGURATION
// ======================================

const MEGA_EMAIL = process.env.MEGA_EMAIL;
const MEGA_PASSWORD = process.env.MEGA_PASSWORD;
const API_TOKEN = process.env.API_TOKEN;

const ENCRYPTION_KEY = Buffer.from(
    process.env.SESSION_ENCRYPTION_KEY || "",
    "base64"
);

const ID_LENGTH = 4;
const ID_CHARS = "abcdefghijklmnopqrstuvwxyz";

// ======================================
// AUTHENTICATION
// ======================================

function authenticate(req) {
    const auth = req.headers.authorization || "";

    if (!API_TOKEN || !auth.startsWith("Bearer ")) {
        return false;
    }

    const supplied = Buffer.from(auth.slice(7));
    const expected = Buffer.from(API_TOKEN);

    return supplied.length === expected.length &&
        crypto.timingSafeEqual(supplied, expected);
}

// ======================================
// ENCRYPTION
// ======================================

function encryptSession(session) {
    const iv = crypto.randomBytes(12);

    const cipher = crypto.createCipheriv(
        "aes-256-gcm",
        ENCRYPTION_KEY,
        iv
    );

    const encrypted = Buffer.concat([
        cipher.update(session, "utf8"),
        cipher.final()
    ]);

    return {
        encrypted: encrypted.toString("base64"),
        iv: iv.toString("base64"),
        authTag: cipher.getAuthTag().toString("base64")
    };
}

// ======================================
// DECRYPTION
// ======================================

function decryptSession(data) {
    const decipher = crypto.createDecipheriv(
        "aes-256-gcm",
        ENCRYPTION_KEY,
        Buffer.from(data.iv, "base64")
    );

    decipher.setAuthTag(
        Buffer.from(data.authTag, "base64")
    );

    return Buffer.concat([
        decipher.update(
            Buffer.from(data.encrypted, "base64")
        ),
        decipher.final()
    ]).toString("utf8");
}

// ======================================
// GENERATE ID
// ======================================

function generateID() {
    let id = "";

    for (let i = 0; i < ID_LENGTH; i++) {
        id += ID_CHARS[
            crypto.randomInt(0, ID_CHARS.length)
        ];
    }

    return id;
}

// ======================================
// CONNECT MEGA
// ======================================

async function connectMega() {
    if (!MEGA_EMAIL || !MEGA_PASSWORD) {
        throw new Error("MEGA configuration missing.");
    }

    if (ENCRYPTION_KEY.length !== 32) {
        throw new Error(
            "SESSION_ENCRYPTION_KEY must decode to 32 bytes."
        );
    }

    return await new Storage({
        email: MEGA_EMAIL,
        password: MEGA_PASSWORD,
        keepalive: false,
        autoload: true
    }).ready;
}

// ======================================
// FIND FILE
// ======================================

function findFile(storage, filename) {
    return (storage.root.children || []).find(file =>
        file.name === filename && !file.directory
    ) || null;
}

// ======================================
// READ DATABASE
// ======================================

async function readDatabase(storage) {
    const file = findFile(storage, MEGA_FILE);

    if (!file) return {};

    const buffer = await file.downloadBuffer();

    const database = JSON.parse(
        buffer.toString("utf8")
    );

    if (
        !database ||
        typeof database !== "object" ||
        Array.isArray(database)
    ) {
        throw new Error("Invalid session database.");
    }

    return database;
}

// ======================================
// WRITE DATABASE
// ======================================

async function writeDatabase(storage, database) {
    const content = Buffer.from(
        JSON.stringify(database, null, 2),
        "utf8"
    );

    const oldFile = findFile(storage, MEGA_FILE);
    const oldTemp = findFile(storage, TEMP_FILE);

    if (oldTemp) {
        await oldTemp.delete();
    }

    const uploaded = await storage.upload(
        TEMP_FILE,
        content
    ).complete;

    if (!uploaded) {
        throw new Error("MEGA upload failed.");
    }

    if (oldFile) {
        await oldFile.delete();
    }

    await uploaded.rename(MEGA_FILE);

    return true;
}

// ======================================
// ERROR HANDLER
// ======================================

function sendError(res, error) {
    console.error("JOEL XMD API:", error);

    return res.status(500).json({
        status: false,
        statusCode: 500,
        creator: CREATOR,
        message: "Internal server error."
    });
}

// ======================================
// MAIN HANDLER
// ======================================

module.exports = async (req, res) => {
    const url = new URL(
        req.url,
        "https://localhost"
    );

    const pathname = url.pathname;
    const method = req.method;

    // ==================================
    // HOME
    // ==================================

    if (method === "GET" && pathname === "/") {
        return res.status(200).json({
            status: true,
            statusCode: 200,
            creator: CREATOR,
            name: "JOEL XMD SESSION UPLOAD API",
            storage: "MEGA Cloud Storage",
            encryption: "AES-256-GCM",
            endpoints: {
                upload: {
                    method: "POST",
                    url: "/api/upload",
                    body: {
                        session: "YOUR_SESSION_STRING"
                    }
                },
                retrieve: {
                    method: "GET",
                    url: "/api/ABCD@joelxmdbot.com"
                }
            }
        });
    }

    // ==================================
    // AUTHENTICATION
    // ==================================

    if (!authenticate(req)) {
        return res.status(401).json({
            status: false,
            statusCode: 401,
            creator: CREATOR,
            message: "Unauthorized. Invalid API token."
        });
    }

    // ==================================
    // UPLOAD SESSION
    // ==================================

    if (
        method === "POST" &&
        pathname === "/api/upload"
    ) {
        const session =
            req.body?.session ||
            req.body?.message;

        if (
            typeof session !== "string" ||
            !session.trim()
        ) {
            return res.status(400).json({
                status: false,
                statusCode: 400,
                creator: CREATOR,
                message: "Session string is required."
            });
        }

        if (session.length > 1000000) {
            return res.status(413).json({
                status: false,
                statusCode: 413,
                creator: CREATOR,
                message: "Session is too large."
            });
        }

        let storage;

        try {
            storage = await connectMega();

            const database = await readDatabase(storage);

            // Generate unique ID
            let id;

            do {
                id = generateID();
            } while (database[id]);

            // Encrypt session
            const encrypted = encryptSession(session);

            // Save record
            database[id] = {
                ...encrypted,
                createdAt: new Date().toISOString()
            };

            await writeDatabase(storage, database);

            return res.status(200).json({
                status: true,
                statusCode: 200,
                creator: CREATOR,
                message: "Session uploaded successfully.",
                id,
                idCode: `${id}@joelxmdbot.com`,
                download: `/api/${id}@joelxmdbot.com`
            });

        } catch (error) {
            return sendError(res, error);

        } finally {
            if (storage) storage.close();
        }
    }

    // ==================================
    // RETRIEVE SESSION
    // ==================================

    if (
        method === "GET" &&
        (
            pathname.startsWith("/api/") ||
            pathname !== "/"
        )
    ) {
        const idCode = decodeURIComponent(
            pathname.replace(/^\/api\//, "").replace(/^\//, "")
        );

        const id = idCode
            .replace(/@joelxmdbot\.com$/i, "")
            .toUpperCase();

        if (!/^[A-Z]{4}$/.test(id)) {
            return res.status(400).json({
                status: false,
                statusCode: 400,
                creator: CREATOR,
                message: "Invalid session ID."
            });
        }

        let storage;

        try {
            storage = await connectMega();

            const database = await readDatabase(storage);

            const record = database[id];

            if (!record) {
                return res.status(404).json({
                    status: false,
                    statusCode: 404,
                    creator: CREATOR,
                    message: "Session not found."
                });
            }

            // Decrypt original session
            const session = decryptSession(record);

            return res.status(200).json({
                status: true,
                statusCode: 200,
                creator: CREATOR,
                id,
                idCode: `${id}@joelxmdbot.com`,
                session,
                createdAt: record.createdAt
            });

        } catch (error) {
            return sendError(res, error);

        } finally {
            if (storage) storage.close();
        }
    }

    // ==================================
    // 404
    // ==================================

    return res.status(404).json({
        status: false,
        statusCode: 404,
        creator: CREATOR,
        message: "Endpoint not found."
    });
};
