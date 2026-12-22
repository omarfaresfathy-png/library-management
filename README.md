[library-management-README.md](https://github.com/user-attachments/files/36714451/library-management-README.md)
# Library Management API

A REST API for a library system: books, borrowing, returns, and permissions.
Built with **Node.js + Express**, with **JWT** authentication and storage in a JSON file.

## Features

- **JWT authentication** with passwords hashed using `bcrypt`.
- **Roles**: regular users can borrow and return; only the admin can add, edit and delete books.
- **Safe writes**: data is written to a temp file and then `rename`d into place, so a file can't be corrupted halfway through.
- **Operation queue**: every read-modify-write goes through a queue, so two requests at the same moment don't lose each other's changes.
- **Rate limiting** on login (10 attempts per 15 minutes per IP).
- **The user is re-checked on every request** from the database, so a deleted account or a changed role takes effect immediately rather than when the token expires.
- **Pagination**, filtering and search on books.
- A book with an active loan can't be deleted, and the copy count can't be reduced below the number currently on loan.

## Running

```bash
npm install
export JWT_SECRET="put-a-long-random-string-here-at-least-16-chars"
npm start
```

On Windows (PowerShell):

```powershell
$env:JWT_SECRET="put-a-long-random-string-here-at-least-16-chars"
npm start
```

The server runs on <http://localhost:4000>

On first run it creates an admin automatically and prints the password to the console once. Keep it.

## Environment variables

| Variable | Required | Purpose |
|---|---|---|
| `JWT_SECRET` | Yes (at least 16 characters) | Signing key for the tokens |
| `ADMIN_EMAIL` | No | Admin email, defaults to `admin@example.com` |
| `ADMIN_PASSWORD` | No | Admin password; if it isn't set, one is generated and printed once |
| `PORT` | No | Defaults to `4000` |

## API

| Method | Path | Access | Purpose |
|---|---|---|---|
| `POST` | `/auth/register` | public | Register a user |
| `POST` | `/auth/login` | public | Log in |
| `GET` | `/books` | public | List books (search, filtering, pagination) |
| `GET` | `/books/:id` | public | Single book |
| `POST` | `/books` | admin | Add a book |
| `PUT` | `/books/:id` | admin | Edit a book |
| `DELETE` | `/books/:id` | admin | Delete a book |
| `POST` | `/borrow` | user | Borrow a book |
| `POST` | `/return` | user | Return a book |
| `GET` | `/borrows` | user | My loans (the admin sees all of them) |
| `GET` | `/health` | public | Server status |

### Example

```bash
# register
curl -X POST http://localhost:4000/auth/register \
  -H 'Content-Type: application/json' \
  -d '{"name":"Omar","email":"omar@example.com","password":"password123"}'

# add a book (after logging in as admin)
curl -X POST http://localhost:4000/books \
  -H "Authorization: Bearer <TOKEN>" \
  -H 'Content-Type: application/json' \
  -d '{"title":"Clean Code","author":"Robert Martin","copiesTotal":3}'

# borrow
curl -X POST http://localhost:4000/borrow \
  -H "Authorization: Bearer <TOKEN>" \
  -H 'Content-Type: application/json' \
  -d '{"bookId":"<BOOK_ID>","days":14}'
```

## Structure

```
library-management/
├── server.js       # the whole API
├── package.json
└── data.json       # created automatically on first run
```
