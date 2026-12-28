use std::collections::HashMap;

use rusqlite::params;
use serde::{Deserialize, Serialize};
use design_model::NodeId;

use crate::remote::{Edit, Outgoing};
use crate::{Db, DbError, LOCAL_USER, sql};

pub const LIMIT: usize = 8;
pub const MAX_SPACING: u16 = 512;
pub const MAX_COUNT: u16 = 64;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum GridKind {
    #[default]
    Grid,
    Columns,
    Rows,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum GridAlign {
    #[default]
    Stretch,
    Start,
    Center,
    End,
}

fn default_count() -> u16 { 12 }
fn default_gutter() -> u16 { 20 }

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Grid {
    #[serde(default)]
    pub kind: GridKind,
    #[serde(default = "default_count")]
    pub count: u16,
    #[serde(default = "default_gutter")]
    pub gutter: u16,
    #[serde(default)]
    pub margin: u16,
    #[serde(default)]
    pub align: GridAlign,
    /// Square pitch, or fixed track size. Also read by older browsers for stretched tracks.
    pub spacing: u16,
    pub rgb: u32,
    pub opacity: u8,
    pub visible: bool,
}

impl Default for Grid {
    fn default() -> Self {
        Self {
            kind: GridKind::Grid, count: default_count(), gutter: default_gutter(), margin: 0,
            align: GridAlign::Stretch, spacing: 8, rgb: 0x4d6bfa, opacity: 10, visible: true,
        }
    }
}

fn valid(grids: &[Grid]) -> bool {
    grids.len() <= LIMIT && grids.iter().all(|g| {
        (1..=MAX_SPACING).contains(&g.spacing) && (1..=MAX_COUNT).contains(&g.count)
            && g.gutter <= MAX_SPACING && g.margin <= MAX_SPACING && g.rgb <= 0xffffff && g.opacity <= 100
    })
}

impl Db {
    pub fn frame_grids(&self, design: &str) -> Result<HashMap<NodeId, Vec<Grid>>, DbError> {
        let mut stmt = self.conn.prepare(
            "SELECT frame_id, grids FROM design_frame_grids WHERE design_id = ?1 AND user_id = ?2"
        ).map_err(sql("read frame grids"))?;
        let rows = stmt.query_map(params![design, LOCAL_USER], |r| {
            Ok((r.get(0)?, r.get::<_, String>(1)?))
        }).map_err(sql("read frame grids"))?;
        let mut out = HashMap::new();
        for row in rows {
            let (id, json) = row.map_err(sql("read frame grids"))?;
            if let Ok(grids) = serde_json::from_str::<Vec<Grid>>(&json)
                && !grids.is_empty() && valid(&grids)
            {
                out.insert(id, grids);
            }
        }
        Ok(out)
    }

    pub fn set_frame_grids(&self, design: &str, frame: &str, grids: &[Grid]) -> Result<(), DbError> {
        if !valid(grids) {
            return Err(DbError::Invalid("Check the grid size, count, gutter, margin, colour and opacity.".into()));
        }
        if grids.is_empty() {
            self.conn.execute(
                "DELETE FROM design_frame_grids WHERE design_id = ?1 AND user_id = ?2 AND frame_id = ?3",
                params![design, LOCAL_USER, frame],
            ).map_err(sql("remove frame grids"))?;
        } else {
            let json = serde_json::to_string(grids).map_err(|e| DbError::Invalid(format!("Could not encode grids ({e}).")))?;
            self.conn.execute(
                "INSERT INTO design_frame_grids (design_id, user_id, frame_id, grids) VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT(design_id, user_id, frame_id) DO UPDATE SET grids = excluded.grids",
                params![design, LOCAL_USER, frame, json],
            ).map_err(sql("save frame grids"))?;
        }
        self.outbox.push(design, || Outgoing::new(Edit::Grids { frame: frame.into(), grids: grids.iter().copied().map(Into::into).collect() }, Vec::new()));
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn old_grids_load_as_squares_and_always_write_the_pattern() {
        let grid: Grid = serde_json::from_str(r#"{"spacing":16,"rgb":0,"opacity":35,"visible":false}"#).expect("old grid");
        assert_eq!((grid.kind, grid.count, grid.gutter, grid.margin, grid.align),
            (GridKind::Grid, 12, 20, 0, GridAlign::Stretch));
        assert_eq!(serde_json::to_value(grid).expect("wire")["kind"], "grid");
        let tracks = Grid { kind: GridKind::Columns, ..grid };
        assert!(valid(&[tracks]));
        for bad in [Grid { spacing: 0, ..tracks }, Grid { count: 0, ..tracks }, Grid { count: 65, ..tracks },
            Grid { gutter: 513, ..tracks }, Grid { margin: 513, ..tracks }] {
            assert!(!valid(&[bad]));
        }
    }

    #[test]
    fn grids_are_local_view_state_not_document_edits() {
        let db = Db::in_memory().expect("db");
        let a = db.create("First").expect("design");
        let b = db.create("Second").expect("design");
        let grid = Grid::default();
        let coarse = Grid { spacing: 32, visible: false, ..grid };
        db.set_frame_grids(&a.id, "board", &[grid, coarse]).expect("save");
        db.set_frame_grids(&a.id, "other", &[grid]).expect("other board");
        assert!(db.frame_grids(&b.id).expect("different design").is_empty());
        assert_eq!(db.revision(&a.id).expect("revision"), Some(a.revision));
        assert!(db.set_frame_grids(&a.id, "board", &[Grid { spacing: 0, ..grid }]).is_err());
        assert_eq!(db.frame_grids(&a.id).expect("read")["board"], [grid, coarse]);
        db.set_frame_grids(&a.id, "board", &[]).expect("clear");
        assert_eq!(db.frame_grids(&a.id).expect("read"), HashMap::from([("other".to_owned(), vec![grid])]));
    }
}
