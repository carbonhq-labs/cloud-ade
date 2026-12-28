//! Page-local ruler guides. These never enter the document, transaction log or outbox.

use std::collections::HashMap;

use rusqlite::params;
use serde::{Deserialize, Serialize};
use design_model::PageId;

use crate::{Db, DbError, LOCAL_USER, PAGE_ONE_KEY, sql};

pub const LIMIT: usize = 128;

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct CanvasGuide {
    pub vertical: bool,
    pub at: f32,
}

fn validate(guides: &[CanvasGuide]) -> Result<(), DbError> {
    if guides.len() > LIMIT || guides.iter().any(|g| !g.at.is_finite() || g.at.fract() != 0.) {
        return Err(DbError::Invalid(format!("Use up to {LIMIT} guides per page at whole, finite coordinates.")));
    }
    Ok(())
}

impl Db {
    pub fn canvas_guides(&self, design: &str) -> Result<HashMap<PageId, Vec<CanvasGuide>>, DbError> {
        let mut stmt = self.conn.prepare(
            "SELECT page_key, guides FROM design_guides WHERE design_id = ?1 AND user_id = ?2"
        ).map_err(sql("read ruler guides"))?;
        let rows = stmt.query_map(params![design, LOCAL_USER], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
        }).map_err(sql("read ruler guides"))?;
        let mut out = HashMap::new();
        for row in rows {
            let (key, json) = row.map_err(sql("read ruler guides"))?;
            let guides: Vec<CanvasGuide> = serde_json::from_str(&json)
                .map_err(|e| DbError::Invalid(format!("Could not read ruler guides ({e}). Check the saved guide data.")))?;
            validate(&guides)?;
            out.insert((key != PAGE_ONE_KEY).then_some(key), guides);
        }
        Ok(out)
    }

    pub fn set_canvas_guides(&self, design: &str, page: Option<&str>, guides: &[CanvasGuide]) -> Result<(), DbError> {
        validate(guides)?;
        if page == Some(PAGE_ONE_KEY) {
            return Err(DbError::Invalid("Use a page id, or no id for the first page.".into()));
        }
        let key = page.unwrap_or(PAGE_ONE_KEY);
        if guides.is_empty() {
            self.conn.execute(
                "DELETE FROM design_guides WHERE design_id = ?1 AND user_id = ?2 AND page_key = ?3",
                params![design, LOCAL_USER, key],
            ).map_err(sql("remove ruler guides"))?;
        } else {
            let json = serde_json::to_string(guides).map_err(|e| DbError::Invalid(format!("Could not encode ruler guides ({e}).")))?;
            self.conn.execute(
                "INSERT INTO design_guides (design_id, user_id, page_key, guides) VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT(design_id, user_id, page_key) DO UPDATE SET guides = excluded.guides",
                params![design, LOCAL_USER, key, json],
            ).map_err(sql("save ruler guides"))?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn guides_are_validated_page_local_and_deleted_with_the_design() {
        let mut db = Db::in_memory().expect("db");
        let a = db.create("A").expect("design");
        let b = db.create("B").expect("design");
        let x = CanvasGuide { vertical: true, at: -23. };
        let y = CanvasGuide { vertical: false, at: 100. };
        db.record_edits();
        assert!(db.set_canvas_guides(&a.id, Some(""), &[x]).is_err());
        db.set_canvas_guides(&a.id, None, &[x]).expect("first");
        db.set_canvas_guides(&a.id, Some("page"), &[y]).expect("second");
        db.set_canvas_guides(&a.id, None, &[y, x]).expect("update");
        assert!(db.canvas_guides(&b.id).expect("other").is_empty());
        for at in [0.5, f32::NAN, f32::INFINITY, f32::NEG_INFINITY] {
            assert!(db.set_canvas_guides(&a.id, None, &[CanvasGuide { at, ..x }]).is_err());
        }
        assert!(db.set_canvas_guides(&a.id, None, &[x; LIMIT + 1]).is_err());
        assert_eq!(db.canvas_guides(&a.id).expect("read")[&None], [y, x]);
        db.set_canvas_guides(&a.id, None, &[]).expect("remove");
        assert_eq!(db.canvas_guides(&a.id).expect("read"), HashMap::from([(Some("page".into()), vec![y])]));
        assert_eq!(db.revision(&a.id).expect("revision"), Some(a.revision));
        assert!(db.take_edits(&a.id).is_empty());
        db.delete_confirmed(&a.id).expect("delete");
        assert!(db.canvas_guides(&a.id).expect("cascade").is_empty());
    }
}
