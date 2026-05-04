/**
 * Google Photos OAuth2 Authentication Helper
 * Adapted from flickr-to-google-photos project.
 * 
 * Scopes:
 *   - readonly.appcreateddata  → read our #FlickrMigration photos
 *   - appendonly               → create albums + add photos to them
 *   - edit.appcreateddata      → manage app-created media items
 */

import fs from 'fs';
import path from 'path';
import http from 'http';
import { google } from 'googleapis';
import open from 'open';

const PROJECT_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const CREDENTIALS_PATH = path.join(PROJECT_ROOT, 'credentials.json');
const TOKEN_PATH = path.join(PROJECT_ROOT, 'token.json');

const SCOPES = [
  'https://www.googleapis.com/auth/photoslibrary.appendonly',
  'https://www.googleapis.com/auth/photoslibrary.edit.appcreateddata',
  'https://www.googleapis.com/auth/photoslibrary.readonly.appcreateddata',
];

const REDIRECT_PORT = 3333;
const REDIRECT_URI = `http://localhost:${REDIRECT_PORT}`;

/**
 * Returns an authenticated OAuth2 client.
 * On first run, opens browser for interactive authorization.
 * On subsequent runs, loads saved token and refreshes if expired.
 */
export async function getAuthClient() {
  const credentials = JSON.parse(fs.readFileSync(CREDENTIALS_PATH, 'utf-8'));
  const { client_id, client_secret } = credentials.installed || credentials.web;
  
  const oauth2Client = new google.auth.OAuth2(client_id, client_secret, REDIRECT_URI);

  if (fs.existsSync(TOKEN_PATH)) {
    const token = JSON.parse(fs.readFileSync(TOKEN_PATH, 'utf-8'));
    oauth2Client.setCredentials(token);
    
    // Refresh if expired
    if (token.expiry_date && token.expiry_date < Date.now()) {
      console.log('🔄 Token expired, refreshing...');
      const { credentials: newCreds } = await oauth2Client.refreshAccessToken();
      oauth2Client.setCredentials(newCreds);
      fs.writeFileSync(TOKEN_PATH, JSON.stringify(newCreds, null, 2));
      console.log('✅ Token refreshed');
    }
    
    return oauth2Client;
  }

  // First run — interactive browser auth
  return authorizeInteractive(oauth2Client);
}

/**
 * Opens browser for OAuth consent flow and captures callback.
 */
async function authorizeInteractive(oauth2Client) {
  const authUrl = oauth2Client.generateAuthUrl({
    access_type: 'offline',
    scope: SCOPES,
    prompt: 'consent',
  });

  return new Promise((resolve, reject) => {
    const server = http.createServer(async (req, res) => {
      try {
        const url = new URL(req.url, `http://localhost:${REDIRECT_PORT}`);
        const code = url.searchParams.get('code');
        
        if (!code) {
          res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end('<h1>❌ No authorization code received</h1>');
          return;
        }

        const { tokens } = await oauth2Client.getToken(code);
        oauth2Client.setCredentials(tokens);
        fs.writeFileSync(TOKEN_PATH, JSON.stringify(tokens, null, 2));

        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<h1>✅ Authorization successful!</h1><p>You can close this tab.</p>');
        
        console.log('✅ Authorization complete, token saved');
        server.close();
        resolve(oauth2Client);
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<h1>❌ Authorization error</h1><pre>${err.message}</pre>`);
        reject(err);
      }
    });

    server.listen(REDIRECT_PORT, () => {
      console.log(`\n🔐 Opening browser for Google Photos authorization...`);
      console.log(`   If browser didn't open, navigate to:\n   ${authUrl}\n`);
      open(authUrl);
    });
  });
}

// Direct execution — test auth
const isDirectRun = process.argv[1] && 
  path.resolve(process.argv[1]).includes('google_auth');

if (isDirectRun) {
  getAuthClient()
    .then((client) => {
      console.log('🎉 OAuth client ready. Scopes:', SCOPES.map(s => s.split('.').pop()).join(', '));
      process.exit(0);
    })
    .catch((err) => {
      console.error('❌ Auth error:', err.message);
      process.exit(1);
    });
}
