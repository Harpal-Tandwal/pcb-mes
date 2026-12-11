# PCB Movement Control System (MES)

Node.js + Express + PostgreSQL + plain HTML/CSS/JS.

## Install on a new machine
Requirements: **Node.js 18+** and **PostgreSQL 13+** (developed on PostgreSQL 18).

```bash
git clone <repo-url> pcb-mes
cd pcb-mes
npm install
copy .env.example .env        # Windows  (Linux/macOS: cp .env.example .env)
#   edit .env: PGPASSWORD = your postgres password, ADMIN_PASSWORD = first admin password
```

**Create the database** with either option. You can also skip this step: `npm start` creates the database and tables if they are missing.

- **Option A, the script.** It reads `.env` and doesn't need psql.
  ```bash
  npm run db:setup                         # database + tables
  npm run db:setup -- --with-master-data   # + machines, routes, models, lines from the dev machine
  ```
- **Option B, plain SQL in psql** (the `database/` folder):
  ```bash
  psql -U postgres -f database/01_create_database.sql          # creates database pcb_mes
  psql -U postgres -d pcb_mes -f database/02_schema.sql        # all tables & indexes
  psql -U postgres -d pcb_mes -f database/03_master_data.sql   # optional master data
  ```

**Start the app:**
```bash
npm start            # http://localhost:3000
```
Log in with `admin` and the `ADMIN_PASSWORD` from `.env`. If it wasn't set, the password is `admin`. Change it after the first login.

| `database/` file | Contents |
|---|---|
| `01_create_database.sql` | `CREATE DATABASE pcb_mes` |
| `02_schema.sql` | The complete schema: all tables, keys and indexes. Safe to run more than once. |
| `03_master_data.sql` | Optional master data: machines, routes, route steps, models and line running models. It has no production data and no users. Rows that already exist are skipped. |

To copy **everything, including production data**, from one machine to another:
```bash
pg_dump -U postgres -Fc pcb_mes > pcb_mes.backup
pg_restore -U postgres -d pcb_mes --clean --if-exists pcb_mes.backup   # on the target machine
```

`npm run seed` adds demo master data through the API, so the server must be running.

## Workflow: mapping at a mid stage
- **Machine → Identifies product by**: each machine reads one reference.
  - `Board ID`
  - `Union barcode`
  - `Board ID + union` (this also links the two IDs)
  - `PCB barcode` (the result applies only to the PCBs sent)
- **Route → mapping stage**: you mark one step as the mapping stage. Its machine sends `board_id` + union barcode + PCB barcodes, through `POST /api/mapping` or `/api/machine-data`.
  - The system links the IDs and merges the history recorded earlier under each of them.
  - It then requires every earlier stage. A stage that was never passed blocks the product as `NOT_TESTED`, at that stage.
- **Before mapping**: a product is checked only against the stages that use an identifier it already has. For example, a board ID seen at laser marking is checked only against board-ID stages. The other stages are checked when the product is mapped.
- **Lines → running model**: a product seen before mapping has no model of its own. It takes the model of its line, unless the machine sends `model`.
- **Manual mapping** (the Barcode mapping screen, or `POST /api/mapping` without `machine_id`) links the IDs only. It does not pass the mapping stage.

## Model number & escape detection
`model_number` in `/api/machine-data` and `/api/mapping` is optional but recommended.
- **Registered model must match.** If the product's registered model differs, the data is rejected with `409` (model mismatch). An unknown model number gets `400`.
- **New products:** a product seen for the first time is registered under the model number. That takes priority over the line's running model.
- **Escape detection:** a product that reaches a stage without passing every earlier stage gets `"escape": true` in the response.
  - Each affected unit lists `escaped_stages` (`[{seq, machine, status: NOT_TESTED | FAILED}]`), with code `ESCAPE_NOT_TESTED` or `ESCAPE_FAILED`.
  - The product is held on the hold dashboard.

## Retest = override
When a machine sends a new result for a stage the product already passed, the newest result replaces the old one. This applies even after the route is completed.
- **PASS** keeps the stage passed.
- **FAIL** blocks the product at that stage.
- Earlier results stay in the history, marked `superseded`. Tracking hides them unless you tick "show overridden results".

## Admin
Log in from the bottom of the sidebar. On the first start the system creates user `admin` with password `admin`, or with `ADMIN_PASSWORD` from `.env` if it is set. Change that password right away.
- **Users & privileges** (admins only): add users, make a user admin, grant **"modify PASS / FAIL results"**, reset passwords, disable users.
- **Modify results** (needs that privilege): load a product, select PCBs, choose a stage and PASS/FAIL, and give a remark. Every change is logged as `RESULT_MODIFIED`, with the user's name.
- API: `POST /api/auth/login`, then send `Authorization: Bearer <token>`. `POST /api/admin/results {units:[{type,id}] | board_pk, seq, result, remark}`. `GET/POST/PUT /api/admin/users`.
- **Not protected by login:** the machine APIs (`/api/machine-data`, `/api/mapping`, `/api/machine-check`) and the other screens.

## Rules enforced
- Each board gets its model's route when it is mapped (a snapshot). Routes that boards use are locked; clone a route to change its sequence.
- Progress is tracked per PCB. If a board has no PCBs yet, progress is tracked for the whole board.
- A unit moves forward only on a **PASS at the expected (next) stage**.
- **FAIL** at the expected stage → blocked (`FAIL`). A PASS on retest at the same stage unblocks it and moves it forward.
- Data from a **later** stage while an earlier one is untested → rejected and blocked (`NOT_TESTED`). A PASS at the pending stage unblocks it.
- A machine that is not in the route → rejected and blocked (`WRONG_MACHINE`).
- Data from an already-passed stage, or after the route is completed → rejected (state unchanged).
- Hold dashboard: **Approve** records the pending stage as manually approved and moves the unit to the next stage. **Release** clears the hold without passing the stage. Both need a user and a remark, and both are kept in the history.

## Machine API
`POST /api/machine-data`
```json
{ "machine_id": "AOI-01", "line": "SMT-L1", "board_id": "BRD0001", "barcode": "UNI0001",
  "barcode_array": ["PCB0001-1","PCB0001-2"], "date_time": "2026-12-10T10:15:00", "result": "PASS" }
```
- `board_id`, `barcode` and `barcode_array` are each optional, but at least one is required.
- `barcode` can be a union barcode or a PCB barcode.
- When PCB barcodes are given, only those PCBs are affected. Otherwise all PCBs on the board are.
- An optional `model` registers an unknown `board_id` automatically.
- Responses: `200` accepted (`allowed_next` is true only on PASS), `409` rejected or blocked, `404` unknown machine or barcode.

Other endpoints:
- `GET /api/machine-check?machine_id=&barcode=`: interlock pre-check that saves no data.
- `POST /api/mapping {board_id, union_barcode, pcb_barcodes[], model}` and `GET /api/mapping/:barcode`
- `GET /api/track?q=`, `GET /api/holds`, `POST /api/holds/action {action: APPROVE|RELEASE, units:[{type,id}], user, remark}`
- CRUD: `/api/machines`, `/api/routes` (+ `/:id/clone`), `/api/models`. Also `/api/boards`, `/api/events`, `/api/stats`.
