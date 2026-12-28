-- Takes back 107: only the links between requests and preparations go. Requests, researches, lists and their versions stay as they are.
DROP FUNCTION purchase_link_list(), purchase_link(uuid, uuid, integer);
DROP TABLE purchase_links;
