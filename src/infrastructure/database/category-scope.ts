/**
 * SQL for a category and its subcategories, so filtering by a main
 * category ("Fashion & Apparel") also finds vendors in "Footwear".
 * The id must already be validated as an integer.
 */
export function categoryAndChildrenSql(categoryId: number): string {
  const id = Math.trunc(Number(categoryId));
  return `(SELECT "id" FROM "categories" WHERE "id" = ${id} OR "parent_id" = ${id})`;
}
